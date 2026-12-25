package app.pixelroll.android.wall

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The first time: a wall falls into place, and one button asks for the photos. */
@Composable
fun FirstOpen(title: String, more: String, button: String, other: String?, top: Dp, bottom: Dp, notNow: () -> Unit = {}, ask: () -> Unit) {
    val scope = rememberCoroutineScope()
    val calm = LocalCalm.current
    val c = ink
    val falls = remember { List(24) { Body(scope, { calm }, 0f) } }
    LaunchedEffect(Unit) { for ((n, b) in falls.withIndex()) launch { if (!calm) delay(n * 28L); b.to(Fall, 0 to 1f) } }
    Column(Modifier.fillMaxSize().background(c.page).padding(top = top, bottom = bottom + 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Canvas(Modifier.weight(1f).fillMaxWidth()) {
            val gap = 4.dp.toPx()
            val w = (size.width - gap * 3) / 4
            val rows = (size.height / (w + gap)).toInt().coerceIn(1, 6)
            for (i in 0 until rows * 4) {
                val p = falls[i][0]
                val row = i / 4
                val y = (rows - 1 - row) * (w + gap)
                val h = 0.5f + 0.5f * (((i * 37) % 11) / 10f)
                drawRoundRect(lerp(c.pressed, c.brand, h * (1 - row / rows.toFloat() * 0.8f)), Offset((i % 4) * (w + gap), y - (1 - p) * size.height * 0.9f), Size(w, w), CornerRadius((1 - p).coerceIn(0f, 1f) * 18.dp.toPx()), alpha = p.coerceIn(0f, 1f))
            }
        }
        Column(Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(horizontal = 24.dp)) {
            Heading(title, Modifier.padding(top = 28.dp), 31)
            Words(more, faces.text(17.sp).copy(color = c.soft), Modifier.padding(top = 10.dp, bottom = 26.dp))
            BigButton(button, act = ask)
            if (other != null) BigButton(other, kind = Big.QUIET, act = notNow)
        }
    }
}
private val Fall = Spring(0.6f, 0.78f)
