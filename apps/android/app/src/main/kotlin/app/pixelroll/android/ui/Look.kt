package app.pixelroll.android.ui

import android.animation.ValueAnimator
import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.pixelroll.android.R
import app.pixelroll.android.wall.Faces
import app.pixelroll.android.wall.Ink
import app.pixelroll.android.wall.LocalBlurs
import app.pixelroll.android.wall.LocalCalm
import app.pixelroll.android.wall.LocalFaces
import app.pixelroll.android.wall.LocalInk

// The look is the console's, The wall (specs/epics/pixelroll-redesign/design.md
// §2.2): white or black, one petrol, photos that touch. The brand's colour never
// says how safe a photo is; these three do, and never without a word.

@Immutable data class Tones(val good: Color, val waiting: Color, val bad: Color)
private val LocalTones = staticCompositionLocalOf { Tones(Color.Unspecified, Color.Unspecified, Color.Unspecified) }
val tones: Tones @Composable get() = LocalTones.current

val EDGE = 18.dp

private val light = lightColorScheme(
    primary = Color(0xFF00575F), onPrimary = Color.White, background = Color.White, onBackground = Color(0xFF042A2F), surface = Color.White, onSurface = Color(0xFF042A2F),
    surfaceVariant = Color(0xFFEAF1F0), onSurfaceVariant = Color(0xFF435F65), outline = Color(0xFF708A8F), outlineVariant = Color(0xFFD6E0E0), secondaryContainer = Color(0xFFDFEBE9), onSecondaryContainer = Color(0xFF042A2F),
    surfaceContainerHigh = Color.White, surfaceContainer = Color.White, surfaceContainerLow = Color.White, surfaceContainerLowest = Color.White, surfaceContainerHighest = Color(0xFFEAF1F0), error = Color(0xFFA31414), onError = Color.White,
    // What is left out here is Android's own purple.
    primaryContainer = Color(0xFFDFEBE9), onPrimaryContainer = Color(0xFF042A2F), tertiaryContainer = Color(0xFFDFEBE9), onTertiaryContainer = Color(0xFF042A2F),
    inverseSurface = Color(0xFF042A2F), inverseOnSurface = Color(0xFFEEF6F5), inversePrimary = Color(0xFF93E3E7),
)
private val dark = darkColorScheme(
    primary = Color(0xFF93E3E7), onPrimary = Color(0xFF002A2E), background = Color.Black, onBackground = Color(0xFFEEF6F5), surface = Color.Black, onSurface = Color(0xFFEEF6F5),
    surfaceVariant = Color(0xFF121F21), onSurfaceVariant = Color(0xFFA1B9BA), outline = Color(0xFF657E81), outlineVariant = Color(0xFF273C3F), secondaryContainer = Color(0xFF1A2B2D), onSecondaryContainer = Color(0xFFEEF6F5),
    surfaceContainerHigh = Color(0xFF0B1314), surfaceContainer = Color(0xFF0B1314), surfaceContainerLow = Color(0xFF0B1314), surfaceContainerLowest = Color(0xFF0B1314), surfaceContainerHighest = Color(0xFF1A2B2D), error = Color(0xFFFFB0A3), onError = Color(0xFF240000),
    primaryContainer = Color(0xFF1A2B2D), onPrimaryContainer = Color(0xFFEEF6F5), tertiaryContainer = Color(0xFF1A2B2D), onTertiaryContainer = Color(0xFFEEF6F5),
    inverseSurface = Color(0xFFEEF6F5), inverseOnSurface = Color(0xFF042A2F), inversePrimary = Color(0xFF00575F),
)

@OptIn(ExperimentalTextApi::class)
private fun mona(weight: Int, width: Float = 100f) = Font(R.font.mona_sans, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight), FontVariation.width(width)))
private val plain = FontFamily(mona(400), mona(500), mona(600), mona(700))
/** Headings are the same face, set wider. */
private val wide = FontFamily(mona(700, 116f))
private val faces = Faces(plain, wide)

private val type = Typography().let { t ->
    fun TextStyle.of(f: FontFamily) = copy(fontFamily = f)
    Typography(
        displayLarge = t.displayLarge.of(plain),
        displayMedium = t.displayMedium.of(plain),
        displaySmall = t.displaySmall.of(plain),
        headlineLarge = t.headlineLarge.copy(fontFamily = wide, fontWeight = FontWeight.Bold, fontSize = 30.sp, lineHeight = 34.sp),
        headlineMedium = t.headlineMedium.copy(fontFamily = wide, fontWeight = FontWeight.Bold, fontSize = 25.sp, lineHeight = 30.sp),
        titleLarge = t.titleLarge.copy(fontFamily = wide, fontWeight = FontWeight.Bold, fontSize = 20.sp),
        titleMedium = t.titleMedium.of(plain).copy(fontWeight = FontWeight.SemiBold),
        titleSmall = t.titleSmall.of(plain),
        bodyLarge = t.bodyLarge.of(plain),
        bodyMedium = t.bodyMedium.of(plain),
        bodySmall = t.bodySmall.of(plain).copy(fontSize = 13.sp),
        labelLarge = t.labelLarge.of(plain).copy(fontWeight = FontWeight.SemiBold, fontSize = 16.sp),
        labelMedium = t.labelMedium.of(plain).copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
        labelSmall = t.labelSmall.of(plain).copy(fontSize = 13.sp, letterSpacing = 0.sp),
    )
}

@Composable
fun PixelRollTheme(night: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val t = if (night) Tones(Color(0xFF85E0B2), Color(0xFFFFCD7A), Color(0xFFFFB0A3)) else Tones(Color(0xFF0A6140), Color(0xFF7A4100), Color(0xFFA31414))
    CompositionLocalProvider(LocalTones provides t, LocalInk provides if (night) Ink.Dark else Ink.Light, LocalFaces provides faces, LocalBlurs provides (Build.VERSION.SDK_INT >= 31), LocalCalm provides !ValueAnimator.areAnimatorsEnabled()) { MaterialTheme(if (night) dark else light, typography = type, content = content) }
}

/** Our own drawings: a line of two on a field of 24. */
object Icons {
    private fun icon(vararg lines: String) = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).apply {
        for (l in lines) addPath(addPathNodes(l), stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
    }.build()
    val Check = icon("M5 12.500l4.500 4.500L19 7.500")
    val Up = icon("M12 19V6M6 11l6-6 6 6")
    val Back = icon("M19 12H5M11 6l-6 6 6 6")
    val Go = icon("M9 6l6 6-6 6")
    val Plus = icon("M12 5v14M5 12h14")
    val Heart = icon("M12 20s-7-4.500-7-10a4 4 0 0 1 7-2.500A4 4 0 0 1 19 10c0 5.500-7 10-7 10z")
    val HeartFull = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).addPath(addPathNodes("M12 21s-8-5-8-11a5 5 0 0 1 8-3.500A5 5 0 0 1 20 10c0 6-8 11-8 11z"), fill = SolidColor(Color.Black)).build()
    val Share = icon("M15.500 5.500a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M3.500 12a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M15.500 18.500a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M8.200 10.900l7.600-4.200M8.200 13.100l7.600 4.200")
    val Bin = icon("M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13")
    val Safe = icon("M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z")
    val Storage = icon("M4 5h16v6H4zM4 13h16v6H4zM8 8v.01M8 16v.01")
    val Free = icon("M7 3h10v18H7zM12 7v7M9 11l3 3 3-3")
    val Phone = icon("M7 3h10v18H7zM11 18h2")
    val Wait = icon("M12 3.500a8.500 8.500 0 1 0 0 17a8.500 8.500 0 1 0 0-17M12 7.500V12l3 2")
    val Find = icon("M4 10.500a6.500 6.500 0 1 0 13 0a6.500 6.500 0 1 0-13 0M15.500 15.500L20 20")
    val Copy = icon("M9 9h11v11H9zM5 15V5h10")
    val Play = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).addPath(addPathNodes("M8 5l11 7-11 7z"), fill = SolidColor(Color.Black)).build()
    val Picture = icon("M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4")
    val Person = icon("M8.500 8a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0M5 20c0-4 3-6 7-6s7 2 7 6")
    val Close = icon("M6 6l12 12M18 6L6 18")
    val Minus = icon("M5 12h14")
    val More = icon("M12 5v.01M12 12v.01M12 19v.01")
    val Undo = icon("M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10H8")
    val Archive = icon("M4 5h16v4H4zM6 9v10h12V9M10 13h4")
    val About = icon("M3.500 12a8.500 8.500 0 1 0 17 0a8.500 8.500 0 1 0-17 0M12 11v5M12 8v.01")
    val Camera = icon("M4 8h4l1.500-2.500h5L16 8h4v11H4zM8.500 13a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0")
    val Words = icon("M5 7h14M5 12h14M5 17h9")
    val Pin = icon("M12 21c-4-4.500-6.500-8-6.500-11a6.500 6.500 0 0 1 13 0c0 3-2.500 6.500-6.500 11M9.800 10a2.200 2.200 0 1 0 4.400 0a2.200 2.200 0 1 0-4.400 0")
    val Stack = icon("M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4")
    val Moving = icon("M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 4.500a7.500 7.500 0 0 1 7.500 7.500M12 19.500a7.500 7.500 0 0 1-7.500-7.500")
    val Album = icon("M4 8h12v12H4zM8 8V4h12v12h-4")
    val Alert = icon("M12 8v5M12 16.500v.01M12 3l9.500 17h-19z")
}

@Composable
fun Sign(icon: ImageVector, words: String?, size: Dp = 24.dp, tint: Color = LocalContentColor.current) = Icon(icon, words, Modifier.size(size), tint)
