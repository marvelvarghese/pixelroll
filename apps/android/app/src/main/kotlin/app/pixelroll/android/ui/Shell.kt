package app.pixelroll.android.ui

import android.animation.ValueAnimator
import android.os.Build
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.View as AndroidView
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.pixelroll.android.App
import app.pixelroll.android.R
import app.pixelroll.android.data.Tile
import app.pixelroll.android.wall.Feel
import app.pixelroll.android.wall.Opened
import app.pixelroll.android.wall.Plan
import app.pixelroll.android.wall.Section
import app.pixelroll.android.wall.Shot
import app.pixelroll.android.wall.SideState
import app.pixelroll.android.wall.Span
import app.pixelroll.android.wall.Spot
import app.pixelroll.android.wall.ViewState
import app.pixelroll.android.wall.WallState
import app.pixelroll.android.wall.WallWords
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CoroutineScope

/** What all pages share: each page's wall, the one viewer over them, one menu, and the pictures. */
@Stable
class Shell(val app: App, val scope: CoroutineScope, val calm: () -> Boolean, val feel: (Feel) -> Unit) {
    private val walls = HashMap<String, WallState>()
    /** A wall stands where it stood when one comes back to it. */
    fun wall(of: String) = walls.getOrPut(of) { WallState(scope, calm, feel) }
    fun forget(of: String) { if (of !in KEPT) walls.remove(of) }

    val view = ViewState(scope, calm, feel)
    val pictures = Pictured(app, scope)
    val words = AppWords(app)
    /** Years, months or every photo, on the main wall. */
    val times = Times()
    /** The card at the left of the main wall, on which that is chosen. */
    val side = SideState(scope, calm, feel)
    val reel = Reel()
    /** The page whose photos the viewer goes through. */
    var from by mutableStateOf("wall")
        private set
    /** The photo on the wall whose place another of its stack has taken. */
    var stands by mutableStateOf<String?>(null)
    var menu by mutableStateOf<Opened?>(null)
    /** The photo that is being changed, and what takes one out of there. */
    var edits by mutableStateOf<Shot?>(null)
    var leaves: (() -> Unit)? = null
    /** What was pressed last: the page that opens now grows out of it. */
    var cover: Spot? = null
    /** What is typed into the field at the bottom. */
    var asked by mutableStateOf("")

    fun open(from: String, wall: WallState, i: Int) { this.from = from; stands = null; view.open(wall, i) }

    companion object { val KEPT = setOf("wall", "search") }
}

val LocalShell = staticCompositionLocalOf<Shell> { error("no shell") }

@Composable
fun rememberShell(app: App): Shell {
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    return remember(app, view) {
        var last = 0L
        Shell(app, scope, { !ValueAnimator.areAnimatorsEnabled() }) { f ->
            val now = SystemClock.uptimeMillis()
            if (app.prefs.haptics && now - last >= 40) { last = now; view.feels(f) }
        }
    }
}

/** Android's own names for what a hand feels. What an older phone does not know is the nearest that it does. */
private fun AndroidView.feels(f: Feel) {
    val new = Build.VERSION.SDK_INT >= 34
    val eleven = Build.VERSION.SDK_INT >= 30
    val tick = if (new) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK
    val fine = if (new) HapticFeedbackConstants.SEGMENT_FREQUENT_TICK else HapticFeedbackConstants.CLOCK_TICK
    val past = if (new) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.CONTEXT_CLICK
    val on = if (new) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.CONTEXT_CLICK
    val done = if (eleven) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.CONTEXT_CLICK
    performHapticFeedback(when (f) {
        Feel.LEVEL, Feel.ZOOM_STOP, Feel.SECTIONS, Feel.DIAL_ZERO, Feel.CHOOSE -> tick
        Feel.SCRUB, Feel.PICK, Feel.YEAR, Feel.DIAL -> fine
        Feel.DROP, Feel.BACK, Feel.SORT -> past
        Feel.HOLD -> HapticFeedbackConstants.LONG_PRESS
        Feel.HEART, Feel.SECTION, Feel.ON -> on
        Feel.OFF -> if (new) HapticFeedbackConstants.TOGGLE_OFF else HapticFeedbackConstants.CLOCK_TICK
        Feel.DELETE, Feel.UNDO, Feel.DONE -> done
    })
}

/** Whether something on the phone reads the screen: a screen reader, a switch, a test. */
@Composable
fun reads(): Boolean {
    val c = LocalView.current.context
    val m = remember(c) { c.getSystemService(AccessibilityManager::class.java) }
    var on by remember(m) { mutableStateOf(m.isEnabled) }
    DisposableEffect(m) {
        val l = AccessibilityManager.AccessibilityStateChangeListener { on = it }
        m.addAccessibilityStateChangeListener(l)
        onDispose { m.removeAccessibilityStateChangeListener(l) }
    }
    return on || LocalReads.current
}
/** For tests, which look at the page as a screen reader does. */
val LocalReads = staticCompositionLocalOf { false }

/** The parts of the window that Android's own bars and a camera lie over. */
class Edges(val top: Dp, val bottom: Dp, val start: Dp, val end: Dp)
@Composable
fun edges(): Edges {
    val p = WindowInsets.systemBars.union(WindowInsets.displayCutout).asPaddingValues()
    val way = LocalLayoutDirection.current
    return Edges(p.calculateTopPadding(), p.calculateBottomPadding(), p.calculateStartPadding(way), p.calculateEndPadding(way))
}

/** For the photos, in the phone's language. */
class AppWords(private val app: App) : WallWords {
    private val r get() = app.resources
    private val zone = ZoneId.systemDefault()
    private val medium = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
    override fun name(day: Int, span: Span): String {
        val d = LocalDate.ofEpochDay(day.toLong())
        val today = LocalDate.now()
        return when {
            span == Span.YEAR -> "${d.year}"
            span == Span.MONTH -> d.format(DateTimeFormatter.ofPattern(if (d.year == today.year) "LLLL" else "LLLL yyyy"))
            d == today -> app.getString(R.string.today)
            d == today.minusDays(1) -> app.getString(R.string.yesterday)
            else -> d.format(DateTimeFormatter.ofPattern(if (d.year == today.year) "EEE d MMMM" else "EEE d MMMM yyyy"))
        }
    }
    override fun more(section: Section) = (section.to - section.from).let { r.getQuantityString(R.plurals.items, it, number(it)) }
    override fun length(ms: Long) = timeOf(ms)
    override fun spoken(shot: Shot): String {
        val t = shot.of as? Tile
        val said = app.getString(if (shot.video) R.string.video_on else if (t?.motion == true) R.string.live_on else R.string.photo_on, Instant.ofEpochMilli(shot.takenAt).atZone(zone).format(medium))
        return listOfNotNull(
            said, app.getString(R.string.favourited).takeIf { shot.fav }, t?.stack?.takeIf { it > 1 }?.let { r.getQuantityString(R.plurals.in_a_stack, it, it) },
            app.getString(R.string.only_on_phone).takeIf { t?.assetId == null },
        ).joinToString(", ")
    }
    override val pick get() = app.getString(R.string.select)
    override val closer get() = app.getString(R.string.closer)
    override val sizes get() = app.getString(R.string.larger) to app.getString(R.string.smaller)
    override val years get() = app.getString(R.string.scroll_to)
    override fun foot(plan: Plan) = r.getQuantityString(R.plurals.items, plan.size, number(plan.size))
}

/** The newest first, as the tiles are. */
fun shotsOf(tiles: List<Tile>): List<Shot> { val day = Shot.days(); return tiles.map { Shot(it.key, it.takenAt, day(it.takenAt), it.video, it.durationMs, it.favourite, it.ratio, it) } }

fun timeOf(ms: Long): String { val s = ms / 1000; return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60) }
