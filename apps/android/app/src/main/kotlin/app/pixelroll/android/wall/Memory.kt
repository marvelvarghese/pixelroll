package app.pixelroll.android.wall

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

/** A few photos that turn by themselves. The left third goes back, the rest on; held, it stands still; pulled down, it goes. */
@Composable
fun Memory(all: List<Shot>, pictures: Pictures, page: PageState, top: Dp, words: (Shot) -> Pair<String, String>, spoken: (Shot) -> String, closeWords: String, close: () -> Unit) {
    val calm = LocalCalm.current
    var at by remember { mutableIntStateOf(0) }
    var stands by remember { mutableStateOf(false) }
    val time = remember { Animatable(0f) }
    var was by remember { mutableStateOf<Shot?>(null) }
    val fade = remember { Animatable(1f) }
    var begun by remember { mutableIntStateOf(0) }
    fun turn(to: Int) { was = all[at]; begun++; at = to }
    LaunchedEffect(at) { fade.snapTo(if (was == null) 1f else 0f); fade.animateTo(1f, tween(if (calm) 1 else 500)) }
    var ran by remember { mutableIntStateOf(0) }
    LaunchedEffect(at, stands) {
        if (ran != begun) { ran = begun; time.snapTo(0f) }
        if (stands) return@LaunchedEffect
        time.animateTo(1f, tween(((1 - time.value) * 4200).toInt(), easing = LinearEasing))
        if (at < all.lastIndex) turn(at + 1) else close()
    }
    val shot = all.getOrNull(at) ?: return
    val said = spoken(shot)
    Box(Modifier.fillMaxSize().background(Color.Black).semantics { contentDescription = said }.pointerInput(Unit) {
        hands {
            object : Hands {
                override fun tap(at2: Offset) { if (at2.x < size.width * 0.32f) { if (at > 0) turn(at - 1) } else if (at < all.lastIndex) turn(at + 1) else close() }
                override fun held(at: Offset): Drag { stands = true; return object : Drag { override fun move(total: Offset, at: Offset) = Unit; override fun end(speed: Offset, cancelled: Boolean) { stands = false } } }
                override fun drag(from: Offset, by: Offset) = if (by.y > 0) page.drag(close) else null
            }
        }
    }) {
        Canvas(Modifier.fillMaxSize()) {
            fun one(s: Shot, n: Int, t: Float, a: Float) {
                val k = if (calm) 1f else if (n % 2 == 0) mix(1.02f, 1.16f, t) else mix(1.16f, 1.02f, t)
                val x = if (calm) 0f else (if (n % 2 == 0) -1 else 1) * 0.02f * size.width * t
                val w = size.width * k
                val h = size.height * k
                pictures.get(s, size.width.roundToInt())?.let { fill(it, Rect(Offset((size.width - w) / 2 + x, (size.height - h) / 2), Size(w, h)), a) }
            }
            if (fade.value < 1f) was?.let { one(it, at + 1, 1f, 1f) }
            one(shot, at, time.value, fade.value)
            drawRect(Brush.verticalGradient(0f to Color(0x99000000), 1f to Color.Transparent, endY = 130.dp.toPx()), size = Size(size.width, 130.dp.toPx()))
        }
        Column(Modifier.fillMaxWidth().padding(top = top + 4.dp, start = 14.dp, end = 8.dp)) {
            Row(Modifier.fillMaxWidth().padding(end = 6.dp), Arrangement.spacedBy(5.dp)) {
                for (i in all.indices) Box(Modifier.weight(1f).height(4.dp).clip(CircleShape).background(Color(0x66FFFFFF)).drawBehind { drawRect(Color.White, size = Size(size.width * if (i < at) 1f else if (i == at) time.value else 0f, size.height)) })
            }
            Row(Modifier.fillMaxWidth().padding(top = 14.dp), Arrangement.SpaceBetween) {
                val (a, b) = words(shot)
                Plated(a, b)
                Box(Modifier.press(closeWords, act = close).size(48.dp).background(Ink.Plate, CircleShape), Alignment.Center) { Mark(Marks.Close, tint = Color.White) }
            }
        }
    }
}

/** Words on a photo. */
@Composable
fun Plated(a: String, b: String?, modifier: Modifier = Modifier, large: Boolean = false) = Column(modifier.background(Ink.Plate, RoundedCornerShape(20.dp)).padding(horizontal = 18.dp, vertical = 10.dp)) {
    Words(a, faces.head(if (large) 23.sp else 18.sp).copy(color = Color.White), lines = 2)
    if (b != null) Words(b, faces.text(14.sp).copy(color = Color(0xFFC9D9DA)), lines = 1)
}
