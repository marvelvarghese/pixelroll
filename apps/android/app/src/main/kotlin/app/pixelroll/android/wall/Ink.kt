package app.pixelroll.android.wall

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp

/** The colours, white or black. One accent, and it never says how safe a photo is. */
@Immutable
class Ink(
    val dark: Boolean, val page: Color, val words: Color, val soft: Color, val brand: Color, val onBrand: Color, val line: Color,
    val field: Color, val pressed: Color, val group: Color, val good: Color, val waiting: Color, val bad: Color, val onBad: Color,
    val glass: Color, val rim: Color, val edge: Color, val lens: Color, val off: Color,
) {
    companion object {
        val Light = Ink(
            false, Color.White, Color(0xFF042A2F), Color(0xFF435F65), Color(0xFF00575F), Color.White, Color(0xFFD6E0E0),
            Color(0xFFEAF1F0), Color(0xFFDFEBE9), Color(0xFFEEF4F3), Color(0xFF0A6140), Color(0xFF7A4100), Color(0xFFA31414), Color.White,
            Color(0xB8FFFFFF), Color(0xD9FFFFFF), Color(0x1F0B3C42), Color(0x170F4A51), Color(0xFF7E9394),
        )
        val Dark = Ink(
            true, Color.Black, Color(0xFFEEF6F5), Color(0xFFA1B9BA), Color(0xFF93E3E7), Color(0xFF002A2E), Color(0xFF273C3F),
            Color(0xFF121F21), Color(0xFF1E3134), Color(0xFF152123), Color(0xFF85E0B2), Color(0xFFFFCD7A), Color(0xFFFFB0A3), Color(0xFF240000),
            Color(0x99162629), Color(0x38FFFFFF), Color(0x17FFFFFF), Color(0x24FFFFFF), Color(0xFF657E81),
        )
        /** Behind words and signs on a photo, in light and dark alike. */
        val Plate = Color(0xFF041012)
    }
}

val LocalInk = staticCompositionLocalOf { Ink.Light }
val ink: Ink @Composable get() = LocalInk.current

/** The face, and the same face set wider for headings. */
@Immutable
class Faces(val plain: FontFamily, val wide: FontFamily) {
    fun text(size: TextUnit = 16.sp, weight: Int = 400) = TextStyle(fontFamily = plain, fontWeight = FontWeight(weight), fontSize = size, lineHeight = size * 1.3f)
    fun head(size: TextUnit) = TextStyle(fontFamily = wide, fontWeight = FontWeight.Bold, fontSize = size, lineHeight = size * 1.12f)
}
val LocalFaces = staticCompositionLocalOf { Faces(FontFamily.Default, FontFamily.Default) }
val faces: Faces @Composable get() = LocalFaces.current
