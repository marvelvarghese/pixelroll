package app.pixelroll.engine

import java.util.Locale
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray

// The shapes of packages/contracts (auth.ts, photos.ts, membership.ts) that the
// app reads. Only what it uses; a field it does not know is passed over.

@Serializable data class User(val id: String, val email: String, val displayName: String? = null, val lastOrgSlug: String? = null)
@Serializable
data class LoginStarted(val challengeId: String, val delivery: Delivery? = null) {
    /** Stage sends no email and gives the code here. Prod never does. */
    @Serializable data class Delivery(val code: String? = null)
}
@Serializable data class SignedIn(val token: String, val expiresAt: String, val user: User, val renewalToken: String? = null, val deviceId: String? = null)
@Serializable data class SecurityEvent(val id: String, val eventType: String, val metadata: JsonObject = JsonObject(emptyMap()))
@Serializable data class SecurityEvents(val securityEvents: List<SecurityEvent> = emptyList())
@Serializable data class Renewed(val token: String, val renewalToken: String, val deviceId: String)
/** `current` is the phone that asks. */
@Serializable data class Device(val id: String, val name: String, val lastUsedAt: String, val current: Boolean = false)
@Serializable data class Provider(val id: String, val displayName: String)
@Serializable data class Providers(val providers: List<Provider>)
@Serializable data class Org(val id: String, val name: String, val slug: String)
@Serializable data class Orgs(val organizations: List<Org> = emptyList())

@Serializable data class Profile(val user: User)
/** Which mails PixelRoll sends to somebody. What was never chosen is on. */
@Serializable data class Letters(val security: Boolean = true, val invitation: Boolean = true, val billing: Boolean = true, val product: Boolean = true, val support: Boolean = true)
@Serializable internal data class LettersOf(val channel: String, val categories: Map<String, Boolean?> = emptyMap())
@Serializable internal data class ChosenAll(val preferences: List<LettersOf> = emptyList())
@Serializable data class Plan(val name: String? = null)
@Serializable internal data class Billing(val plan: Plan? = null)

@Serializable data class Library(val id: String, val name: String, val role: String, val homeConnectionId: String? = null, val encryption: JsonElement? = null)
@Serializable data class Setup(val libraries: List<Library>)

@Serializable data class Copies(val verified: Int, val wanted: Int, val reason: String? = null)

/** Photos shown as one, by the first of them. */
@Serializable data class Stack(val id: String, val primaryAssetId: String, val count: Int)
@Serializable internal data class Stacked(@Serializable(with = Readable::class) val assets: List<Asset>)
@Serializable data class Tag(val id: String, val name: String)

/** What one can look for besides its name and its time. */
@Serializable
data class About(val place: Where? = null, val exif: JsonObject? = null, val tags: List<Tag> = emptyList()) {
    @Serializable data class Where(val city: String? = null, val state: String? = null, val country: String)
    fun said(what: String): String? = (exif?.get(what) as? JsonPrimitive)?.contentOrNull?.trim()?.ifEmpty { null }
}

/** What is known of one photo besides what a list says. */
@Serializable
data class Details(
    val make: String? = null,
    val model: String? = null,
    val lensModel: String? = null,
    val fNumber: Double? = null,
    val exposureTime: String? = null,
    val iso: Double? = null,
    val focalLength: Double? = null,
    val title: String? = null,
    val description: String? = null,
    /** The camera's own clock, without a zone. */
    val localTime: String? = null,
    val timeZone: String? = null,
    val place: Spot? = null,
    val folder: String? = null,
    /** Where its copies are. Null for whoever sees the photo only through an album. */
    val replicas: List<Replica>? = null,
) {
    @Serializable data class Spot(val lat: Double, val lon: Double, val city: String? = null, val state: String? = null, val country: String? = null)
    /** state: pending, ok, suspect, missing or draining. */
    @Serializable data class Replica(val connectionId: String, val state: String, val verifiedAt: String? = null)

    /** "Fujifilm X-T5", once, where the model says already who made it. */
    val camera: String? get() {
        val m = model ?: return make
        return if (make != null && !m.startsWith(make.substringBefore(" "), ignoreCase = true)) "$make $m" else m
    }
    val exposure: String? get() = listOfNotNull(fNumber?.let { "f/${short(it)}" }, exposureTime?.let { "$it s" }, iso?.let { "ISO ${short(it)}" }, focalLength?.let { "${short(it)} mm" }).joinToString(", ").ifEmpty { null }
    private fun short(n: Double) = "%.1f".format(Locale.ROOT, n).removeSuffix(".0")
}
@Serializable internal data class Detailed(val details: Details)

@Serializable
data class Asset(
    val id: String,
    val libraryId: String,
    val ownerId: String,
    val kind: String,
    val mime: String,
    val sizeBytes: Long,
    /** SHA-1 of what is stored. A server that is not up to date gives none. */
    val checksum: String? = null,
    val encrypted: JsonElement? = null,
    val originalName: String? = null,
    val takenAt: String,
    val width: Int? = null,
    val height: Int? = null,
    val durationMs: Long? = null,
    val favourite: Boolean = false,
    val visibility: String = "timeline",
    val trashedAt: String? = null,
    val replicaState: String,
    val copies: Copies,
    val thumbnail: String = "pending",
    val playback: String? = null,
    val motion: Boolean = false,
    val stack: Stack? = null,
    /** It was edited, and the library keeps the picture that was made of it: its thumbnail, its preview and its size are that one's. */
    val edit: OfEdit? = null,
) {
    /** The file's own, which an encrypted photo's is not. */
    val sha1: String? get() = checksum?.lowercase().takeIf { encrypted == null }
}

/** @param revision the next edit says which one it goes on from */
@Serializable data class OfEdit(val revision: Int, val updatedAt: String)
/** What was done to a photo of the library (PhotoEdit.kt). */
@Serializable data class SavedEdit(val edit: JsonObject, val revision: Int, val updatedAt: String)
@Serializable internal data class EditedPhoto(val asset: Asset)

/** A link that was made just now. */
@Serializable
class MadeLink(val id: String, val key: String? = null)

@Serializable
data class Album(
    val id: String,
    val ownerId: String,
    val name: String,
    /** owner, editor (adds and removes photos) or viewer. */
    val role: String,
    val shared: Boolean = false,
    val assetCount: Int = 0,
    val coverAssetId: String? = null,
) {
    val mayAdd: Boolean get() = role != "viewer"
}
/** Whether a photo is stored as its rules ask, found out when it was asked. Without `proven` it is not, whatever `why` says. */
@Serializable data class Proof(val assetId: String, val proven: Boolean = false, val why: String? = null, val libraryId: String? = null, val sizeBytes: Long? = null, val checksum: String? = null)
@Serializable internal data class Proofs(val proofs: List<Proof>)
/** What a change to many photos did. `refused`: not theirs to change, or gone. */
data class Did(val done: List<String>, val refused: Int)
@Serializable internal data class Viewed(val assets: Map<String, JsonElement>)
@Serializable internal data class Added(val added: List<String>, val refused: List<String>)
@Serializable internal data class Removed(val removed: List<String>)
@Serializable internal data class Acted(val changed: List<String>, val refused: List<String>)
@Serializable internal data class Emptied(val more: Boolean = false)
@Serializable internal data class Updated(@Serializable(with = Readable::class) val assets: List<Asset>, val refused: List<String>)

@Serializable data class UploadedAsset(val asset: Asset, val duplicate: Boolean = false)

@Serializable
data class NewUpload(
    val filename: String,
    val type: String?,
    val sizeBytes: Long,
    val checksum: String,
    val takenAt: String,
    val folder: String? = null,
    val deviceId: String? = null,
    val deviceAssetId: String? = null,
)

@Serializable data class UploadError(val code: String, val message: String)

@Serializable
data class Upload(
    val id: String,
    val state: String,
    val sizeBytes: Long,
    val partBytes: Long,
    val receivedBytes: Long,
    val parts: List<Int>? = null,
    val direct: Boolean = false,
    val sendBytes: Long = 0,
    val error: UploadError? = null,
    val asset: Asset? = null,
    val duplicate: Boolean = false,
) {
    /** False while its storage does not answer: then nothing here says how far it is. */
    val known: Boolean get() = partBytes > 0
    val partCount: Int get() = ((sizeBytes + partBytes - 1) / partBytes).toInt()
    fun partEnd(n: Int): Long = minOf(sizeBytes, n * partBytes)
    /** Bytes the storage has, in whichever order they came. */
    val held: Long get() = parts?.sumOf { partEnd(it) - (it - 1) * partBytes } ?: receivedBytes
}

@Serializable data class Started(val duplicate: Boolean, val upload: Upload? = null, val asset: Asset? = null)
@Serializable data class PartLink(val n: Int, val url: String)
@Serializable data class Links(val kind: String, val parts: List<PartLink> = emptyList(), val url: String? = null, val sendBytes: Long = 0)

@Serializable data class Replicas(val underReplicated: Int, val lastCopy: Int, val lost: Int)
@Serializable data class Health(val status: String, val replicas: Replicas? = null)

@Serializable
data class Connection(
    val id: String,
    val provider: String,
    val label: String,
    val account: String? = null,
    val role: String,
    val state: String,
    val breakerReason: String? = null,
    val usedBytes: Long? = null,
    val quotaUsed: Long? = null,
    val quotaTotal: Long? = null,
    val capBytes: Long? = null,
    val nearlyFull: Boolean = false,
)

@Serializable data class NewConnection(val provider: String, val label: String, val role: String, val credentials: Map<String, String>)

/** One photo, or null where this app cannot read what the server says of it. */
fun readable(e: JsonElement): Asset? = try { json.decodeFromJsonElement(Asset.serializer(), e) } catch (_: IllegalArgumentException) { null }

/** One photo that cannot be read is left out, and the others are there all the same. */
internal object Readable : KSerializer<List<Asset>> {
    private val all = ListSerializer(Asset.serializer())
    override val descriptor = all.descriptor
    override fun serialize(encoder: Encoder, value: List<Asset>) = all.serialize(encoder, value)
    override fun deserialize(decoder: Decoder) = (decoder as JsonDecoder).decodeJsonElement().jsonArray.mapNotNull(::readable)
}

@Serializable data class AssetList(@Serializable(with = Readable::class) val data: List<Asset>, val meta: Meta = Meta()) { @Serializable data class Meta(val cursor: String? = null) }
@Serializable data class Change(val kind: String, val id: String? = null, val op: String? = null, val asset: JsonElement? = null, val albumId: String? = null, val assetId: String? = null) {
    val readable: Asset? get() = asset?.let(::readable)
}
@Serializable data class Changes(val changes: List<Change>, val cursor: String, val more: Boolean = false, val reset: Boolean = false)

@Serializable internal data class Envelope<T>(val data: T)
@Serializable internal data class Failure(@SerialName("error") val error: Body? = null) { @Serializable data class Body(val code: String = "unknown", val message: String = "") }
