package app.pixelroll.android.wall

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

class TidyWords(val title: String, val back: String, val delete: String, val keep: String, val favourite: String, val left: (Int) -> String, val toDelete: (Int) -> String, val allKept: String, val kept: (Int) -> String, val deleteNow: (Int) -> String, val done: String)

/** One card at a time: right keeps, left puts it aside, and nothing is deleted before the question at the end. */
@Composable
fun Tidy(all: List<Shot>, pictures: Pictures, words: TidyWords, spoken: (Shot) -> String, top: Dp, bottom: Dp, back: () -> Unit, heart: (Shot) -> Unit, over: (List<Shot>) -> Unit, done: () -> Unit) {
    val feel = LocalFeel.current
    val calm = LocalCalm.current
    val scope = rememberCoroutineScope()
    val c = ink
    var at by remember { mutableIntStateOf(0) }
    val out = remember { mutableStateListOf<Shot>() }
    var kept by remember { mutableIntStateOf(0) }
    val card = remember { Body(scope, { calm }, 0f, 0f).also { it.near[0] = 0.5f; it.near[1] = 0.5f } }
    var flies by remember { mutableStateOf(false) }
    var wide by remember { mutableFloatStateOf(1f) }
    /** -1 aside, 1 kept, 2 kept and a favourite. */
    fun put(how: Int, speed: Offset = Offset.Zero) {
        val shot = all.getOrNull(at) ?: return
        if (flies) return
        flies = true
        scope.launch {
            if (how == 2) { heart(shot); feel(Feel.HEART); card.to(Away, 0 to 0f, 1 to -wide * 2.4f, speed = mapOf(1 to -wide * 2.4f)).await() }
            else card.to(Away, 0 to how * wide * 1.5f, 1 to card[1] + speed.y * 0.1f, speed = mapOf(0 to if (speed.x == 0f) how * wide * 3 else speed.x)).await()
            if (how < 0) out += shot else kept++
            at++
            card[0] = 0f
            card[1] = 0f
            flies = false
        }
    }
    val go by rememberUpdatedState(::put)
    Column(Modifier.fillMaxSize().background(c.page).padding(top = top, bottom = bottom + 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Round(Marks.Chev, words.back, act = back)
            Heading(words.title, Modifier.weight(1f), 24)
            if (at < all.size) Words(words.left(all.size - at), faces.text(16.sp, 600).copy(color = c.soft), Modifier.padding(end = 6.dp))
        }
        if (at >= all.size) return@Column Over(out, kept, pictures, words, done) { over(out.toList()) }
        Box(Modifier.weight(1f).widthIn(max = 460.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 22.dp).pointerInput(Unit) {
            // On what stands still, not on the card that moves with the finger.
            hands {
                object : Hands {
                    override fun drag(from: Offset, by: Offset): Drag? = if (flies) null else object : Drag {
                        var side = 0
                        override fun move(total: Offset, at: Offset) {
                            card[0] = total.x
                            card[1] = total.y * 0.6f
                            val s = if (total.x > 90 * density) 1 else if (total.x < -90 * density) -1 else 0
                            if (s != side) { side = s; feel(Feel.SORT) }
                        }
                        override fun end(speed: Offset, cancelled: Boolean) {
                            val s = if (speed.x > 600 * density) 1 else if (speed.x < -600 * density) -1 else side
                            if (s != 0 && !cancelled) go(s, speed) else card.to(Spring.Menu, 0 to 0f, 1 to 0f)
                        }
                    }
                }
            }
        }) {
            for (d in 2 downTo 0) {
                val shot = all.getOrNull(at + d) ?: continue
                key(shot.key) {
                    val said = spoken(shot)
                    Box(
                        Modifier.fillMaxSize().graphicsLayer {
                            wide = size.width
                            if (d == 0) { translationX = card[0]; translationY = card[1]; rotationZ = card[0] / density / 22 }
                            else {
                                val near = (hypot(card[0], card[1]) / density / 220).coerceIn(0f, 1f)
                                val q = d - near
                                translationY = q * 14.dp.toPx()
                                scaleX = 1 - q * 0.05f
                                scaleY = scaleX
                                alpha = if (d == 2) 0.4f + 0.6f * near else 1f
                            }
                        }.shadow(12.dp, RoundedCornerShape(28.dp)).clip(RoundedCornerShape(28.dp)).background(c.pressed).semantics { contentDescription = said },
                    ) {
                        Canvas(Modifier.fillMaxSize()) { pictures.get(shot, size.width.roundToInt())?.let { fill(it, Rect(Offset.Zero, size)) } }
                        if (d == 0) for ((side, mark, ground) in listOf(Triple(-1, Marks.Bin, Color(0xFFA31414)), Triple(1, Marks.Check, Color(0xFF00575F)))) Box(
                            Modifier.align(if (side < 0) Alignment.TopEnd else Alignment.TopStart).padding(22.dp).graphicsLayer { alpha = (side * card[0] / density / 90).coerceIn(0f, 1f) }.size(66.dp).background(ground, CircleShape), Alignment.Center,
                        ) { Mark(mark, size = 30.dp, tint = Color.White) }
                    }
                }
            }
        }
        Row(Modifier.padding(top = 6.dp), Arrangement.spacedBy(24.dp)) {
            for ((how, mark, said) in listOf(Triple(-1, Marks.Bin, words.delete), Triple(2, Marks.Heart, words.favourite), Triple(1, Marks.Check, words.keep))) Box(
                Modifier.press(said, by = 0.9f) { if (how != 2) feel(Feel.SORT); put(how) }.size(72.dp).background(c.field, CircleShape), Alignment.Center,
            ) { Mark(mark, size = 28.dp, tint = when (how) { -1 -> c.bad; 1 -> c.brand; else -> c.words }) }
        }
    }
}
private val Away = Spring(0.57f, 1f)

@Composable
private fun Over(out: List<Shot>, kept: Int, pictures: Pictures, words: TidyWords, back: () -> Unit, delete: () -> Unit) = Column(Modifier.fillMaxSize().padding(horizontal = 28.dp), Arrangement.Center, Alignment.CenterHorizontally) {
    if (out.isNotEmpty()) Row(Modifier.padding(bottom = 34.dp).height(150.dp), Arrangement.spacedBy((-52).dp), Alignment.CenterVertically) {
        val some = out.take(5)
        for ((i, s) in some.withIndex()) Canvas(Modifier.graphicsLayer { rotationZ = (i - (some.size - 1) / 2f) * 9 }.shadow(8.dp, RoundedCornerShape(16.dp)).clip(RoundedCornerShape(16.dp)).size(104.dp, 132.dp)) { pictures.get(s, size.width.roundToInt())?.let { fill(it, Rect(Offset.Zero, size)) } }
    }
    Heading(if (out.isEmpty()) words.allKept else words.toDelete(out.size), size = 30)
    Words(words.kept(kept), faces.text(16.sp).copy(color = ink.soft), Modifier.padding(top = 6.dp, bottom = 24.dp))
    if (out.isEmpty()) BigButton(words.done, act = back) else BigButton(words.deleteNow(out.size), kind = Big.BAD, act = delete)
    Spacer(Modifier.heightIn(min = 40.dp))
}
