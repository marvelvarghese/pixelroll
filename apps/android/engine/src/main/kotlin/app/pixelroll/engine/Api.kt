package app.pixelroll.engine

import java.io.IOException
import java.io.InputStream
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.serializer
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody

/** What PixelRoll refused, by its own code. */
/** @param after seconds to wait, where the server says so. */
class ApiError(val status: Int, val code: String, message: String, val after: Long? = null) : IOException(message) {
    /** Trying again can help. What is refused for good is for the person to hear. */
    val passing: Boolean
        get() = status == 429 || status == 408 || status >= 500 ||
            code in setOf("upload_incomplete", "upload_offset_mismatch", "upload_superseded", "provider_rate_limited", "connection_tripped")
    val signedOut: Boolean get() = status == 401
}

val json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

fun httpClient(): OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(20, TimeUnit.SECONDS)
    .readTimeout(120, TimeUnit.SECONDS)
    .writeTimeout(120, TimeUnit.SECONDS)
    .build()

/** Runs a call that ends with the coroutine it is in. */
suspend fun Call.await(): Response = suspendCancellableCoroutine { c: CancellableContinuation<Response> ->
    c.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = c.resumeWithException(e)
        override fun onResponse(call: Call, response: Response) = c.resume(response) { _, r, _ -> r.close() }
    })
}

/**
 * PixelRoll's API, as far as the app needs it. The session goes to this server
 * and nowhere else: the requests to a person's own storage are made elsewhere,
 * without it.
 */
class Api(server: String, val http: OkHttpClient, private val tokens: Tokens) {
    val base = server.trimEnd('/').toHttpUrl()

    init {
        require(base.isHttps || base.host in LOCAL) { "Only https" }
    }

    fun url(path: String): String = base.newBuilder().encodedPath("/").build().toString().trimEnd('/') + path

    suspend fun <T> call(method: String, path: String, type: KSerializer<T>, body: RequestBody? = null, headers: Map<String, String> = emptyMap()): T =
        raw(method, path, body, headers) { json.decodeFromString(type, it) }

    suspend fun <T> raw(method: String, path: String, body: RequestBody? = null, headers: Map<String, String> = emptyMap(), read: (String) -> T): T =
        open(method, path, body, headers) { read(it.string()) }

    /** The original, as it was sent. [read] is given its bytes once and has them to the end, or fails. */
    suspend fun <T> original(org: String, id: String, read: (InputStream) -> T): T = open("GET", "${at(org)}/photos/assets/${enc(id)}/original") { read(it.byteStream()) }

    private suspend fun <T> open(method: String, path: String, body: RequestBody? = null, headers: Map<String, String> = emptyMap(), read: (ResponseBody) -> T): T {
        val request = Request.Builder().url(url(path)).method(method, body ?: if (method in NEEDS_BODY) EMPTY else null)
        headers.forEach { (k, v) -> request.header(k, v) }
        val first = tokens.token(null)
        var res = http.newCall(request.with(first)).await()
        if (res.code == 401 && first != null && body?.isOneShot() != true) {
            val other = try { tokens.token(first) } catch (e: Throwable) { res.close(); throw e }
            if (other != null && other != first) {
                res.close()
                res = http.newCall(request.with(other)).await()
            }
        }
        res.use {
            if (res.isSuccessful) return read(res.body)
            val text = res.body.string()
            val error = runCatching { json.decodeFromString(Failure.serializer(), text).error }.getOrNull()
            throw ApiError(res.code, error?.code ?: "http_${res.code}", error?.message ?: "The server answered ${res.code}", res.header("retry-after")?.toLongOrNull())
        }
    }

    private fun Request.Builder.with(token: String?): Request {
        if (token != null) header("authorization", "Bearer $token")
        return build()
    }

    /** For a client that loads pictures: the session goes with what is asked of this server, and with nothing else. */
    fun signing() = Interceptor { chain ->
        val r = chain.request()
        if (r.url.host != base.host || r.url.port != base.port || r.url.scheme != base.scheme) return@Interceptor chain.proceed(r)
        val first = runBlocking { tokens.token(null) }
        val res = chain.proceed(r.newBuilder().with(first))
        val other = if (res.code == 401 && first != null) runCatching { runBlocking { tokens.token(first) } }.getOrNull() else null
        if (other == null || other == first) return@Interceptor res
        res.close()
        chain.proceed(r.newBuilder().with(other))
    }
    suspend fun token(refused: String? = null): String? = tokens.token(refused)

    private suspend inline fun <reified T> get(path: String): T = call("GET", path, Envelope.serializer(serializer<T>())).data
    private suspend inline fun <reified T> send(method: String, path: String, body: RequestBody? = null, headers: Map<String, String> = emptyMap()): T =
        call(method, path, Envelope.serializer(serializer<T>()), body, headers).data

    // Signing in

    suspend fun loginStart(email: String): LoginStarted = send("POST", "/v1/auth/login/start", fields("email" to email))
    suspend fun loginComplete(challengeId: String, code: String, phone: String): SignedIn {
        val body = buildJsonObject {
            put("challengeId", challengeId)
            put("code", code)
            put("device", buildJsonObject { put("name", phone); put("kind", "android") })
        }
        return send("POST", "/v1/auth/login/complete", body.toString().toRequestBody(JSON))
    }
    /** The last time a phone of this account was ended because its sign-in had been copied. No email says so, so the app does. */
    suspend fun copied(): String? = get<SecurityEvents>("/v1/auth/security-events").securityEvents
        .firstOrNull { it.eventType == "device.ended" && it.metadata["why"] == JsonPrimitive("copied") }?.id
    suspend fun renew(token: String): Renewed = send("POST", "/v1/auth/devices:renew", fields("renewalToken" to token))
    suspend fun logout() { raw("POST", "/v1/auth/logout") { } }
    suspend fun devices(): List<Device> = get("/v1/auth/devices")
    /** Ended by somebody else meanwhile is ended as well. */
    suspend fun endDevice(id: String) {
        try { raw("DELETE", "/v1/auth/devices/${enc(id)}") { } } catch (e: ApiError) { if (e.code != "not_found") throw e }
    }
    /** Whether an account can be deleted on this server. Where it cannot, it has no such route. */
    suspend fun deletable(): Boolean =
        try { raw("GET", "/v1/auth/account/deletion") { }; true } catch (e: ApiError) { if (e.code != "not_found") throw e; false }
    suspend fun providers(): List<Provider> = get<Providers>("/v1/auth/oauth/providers").providers
    suspend fun organizations(): List<Org> = get<Orgs>("/v1/organizations").organizations

    // What can be set

    suspend fun rename(name: String): User = send<Profile>("PATCH", "/v1/auth/profile", fields("displayName" to name)).user
    suspend fun letters(org: String): Letters {
        val c = get<ChosenAll>("/v1/notifications/preferences?orgId=${enc(org)}&channel=email").preferences.firstOrNull { it.channel == "email" }?.categories.orEmpty()
        fun on(what: String) = c[what] != false
        return Letters(on("security"), on("invitation"), on("billing"), on("product"), on("support"))
    }
    /** All of them at once, as the server keeps them. */
    suspend fun letters(org: String, to: Letters) {
        val who = get<Profile>("/v1/auth/profile").user.id
        val body = buildJsonObject {
            put("orgId", org); put("subjectKind", "user"); put("subjectId", who); put("channel", "email")
            put("categories", buildJsonObject { put("security", to.security); put("invitation", to.invitation); put("billing", to.billing); put("product", to.product); put("support", to.support) })
        }
        raw("PUT", "/v1/notifications/preferences", body.toString().toRequestBody(JSON)) { }
    }
    suspend fun plan(org: String): Plan = get<Billing>("${at(org)}/billing/summary").plan ?: Plan()

    // Libraries and storage

    /** Makes the photo service's own record of the workspace, or finds it. */
    suspend fun setup(org: String): Setup = send("POST", "${at(org)}/photos/tenants")
    suspend fun connections(org: String): List<Connection> = get("${at(org)}/storage/connections")
    suspend fun health(org: String): Health = get("${at(org)}/storage/health")
    suspend fun connect(org: String, input: NewConnection): Connection =
        send("POST", "${at(org)}/storage/connections", json.encodeToString(NewConnection.serializer(), input).toRequestBody(JSON))

    // Photos

    suspend fun changes(org: String, since: String): Changes = get("${at(org)}/photos/changes?since=${enc(since)}")
    suspend fun search(org: String, libraryId: String?, filter: JsonObject, cursor: String?): AssetList {
        val body = buildJsonObject {
            libraryId?.let { put("libraryId", it) }
            put("limit", 500)
            filter.forEach { (k, v) -> put(k, v) }
            cursor?.let { put("cursor", it) }
        }
        return call("POST", "${at(org)}/photos/search", AssetList.serializer(), body.toString().toRequestBody(JSON))
    }
    /** Which of them there are and this person may see, wherever they are. At most 500. The answer has more, in a shape of its own, which is not Asset's. */
    suspend fun known(org: String, assets: List<String>): Set<String> = send<Viewed>("POST", "${at(org)}/photos/assets:view", ids(assets)).assets.keys
    /** Where, with what camera, and the words that go with each; at most 500. One that is not in the answer is not this person's to see, or gone. */
    suspend fun about(org: String, assets: List<String>): Map<String, About> =
        send<Viewed>("POST", "${at(org)}/photos/assets:view", ids(assets)).assets.mapValues { (_, a) -> runCatching { json.decodeFromJsonElement(About.serializer(), a) }.getOrDefault(About()) }
    suspend fun asset(org: String, id: String): Asset = get("${at(org)}/photos/assets/${enc(id)}")
    suspend fun details(org: String, id: String): Details = get<Detailed>("${at(org)}/photos/assets/${enc(id)}").details
    /** Shown as one from now on, by the first of them. One that was in another stack leaves it. Gives them as they are now. */
    suspend fun stack(org: String, ids: List<String>): List<Asset> = send<Stacked>("POST", "${at(org)}/photos/stacks", ids(ids)).assets
    /** Another of them stands for the stack. */
    suspend fun lead(org: String, stack: String, id: String): List<Asset> = send<Stacked>("PATCH", "${at(org)}/photos/stacks/${enc(stack)}", fields("primaryAssetId" to id)).assets
    /** The stack goes, its photos stay. */
    suspend fun unstack(org: String, stack: String) { raw("DELETE", "${at(org)}/photos/stacks/${enc(stack)}") { } }
    /** The countries there are photos of; or, of one, its towns. */
    suspend fun places(org: String, country: String? = null): List<Place> = get("${at(org)}/photos/places" + (country?.let { "?country=${enc(it)}" } ?: ""))
    /** Each country and after it its towns, for one to be picked. Few people have been to more than this. */
    suspend fun countriesAndTowns(org: String): List<Place> = coroutineScope {
        val countries = places(org)
        val towns = countries.take(40).chunked(5).flatMap { some -> some.map { c -> async { places(org, c.country).filter { it.city != null || it.state != null } } }.awaitAll() }
        countries.flatMapIndexed { n, c -> listOf(c) + towns.getOrElse(n) { emptyList() } }
    }
    /** Up to `PROVE_MOST`. One that is not in the answer is not proven. */
    suspend fun prove(org: String, assets: List<String>): List<Proof> = send<Proofs>("POST", "${at(org)}/photos/assets:prove", ids(assets)).proofs
    suspend fun trash(org: String, ids: List<String>): Did = act(org, "trash", ids)
    suspend fun restore(org: String, ids: List<String>): Did = act(org, "restore", ids)
    /** For good. Only what is in the trash, and only for whoever added it or owns its library. */
    suspend fun erase(org: String, ids: List<String>): Did = act(org, "delete", ids)
    private suspend fun act(org: String, what: String, ids: List<String>) = many(ids) { some ->
        send<Acted>("POST", "${at(org)}/photos/assets:$what", ids(some)).let { Did(it.changed, it.refused.size) }
    }
    suspend fun trashed(org: String, cursor: String?): AssetList = call("GET", "${at(org)}/photos/trash${page(cursor)}", AssetList.serializer())
    /** All of it that is in a library of one's own, a piece at a time. */
    suspend fun emptyTrash(org: String) { do { val left = send<Emptied>("POST", "${at(org)}/photos/trash:empty", fields()).more } while (left) }
    suspend fun favourite(org: String, ids: List<String>, on: Boolean): Did = update(org, ids) { put("favourite", on) }
    /** Out of the wall and still in the library, or back. */
    suspend fun archive(org: String, ids: List<String>, on: Boolean): Did = update(org, ids) { put("visibility", if (on) "archive" else "timeline") }
    /** Only for the one whose it is, and out of every list, link and album; or back among the others. */
    suspend fun lock(org: String, ids: List<String>, on: Boolean): Did = update(org, ids) { put("visibility", if (on) "locked" else "timeline") }
    /** Date, place or description of one photo (Edits.kt), as it is afterwards; null when it is not theirs to change. */
    suspend fun edit(org: String, id: String, what: JsonObject): Asset? {
        val body = JsonObject(what + ("assetIds" to JsonArray(listOf(JsonPrimitive(id)))))
        return send<Updated>("POST", "${at(org)}/photos/assets:update", body.toString().toRequestBody(JSON)).assets.firstOrNull()
    }
    /** What was done to a photo's picture, or null where nothing was. */
    suspend fun savedEdit(org: String, id: String): SavedEdit? = get("${at(org)}/photos/assets/${enc(id)}/edit")
    /** The picture that was made of it, beside its original. @param revision of the edit it goes on from, 0 for none; `conflict` when there is another by now */
    suspend fun keepEdit(org: String, id: String, edit: JsonObject, revision: Int, picture: RequestBody): Asset {
        val said = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(edit.toString().toByteArray())
        return send<EditedPhoto>("PUT", "${at(org)}/photos/assets/${enc(id)}/edit", picture, mapOf("x-pixelroll-edit" to said, "x-pixelroll-edit-revision" to "$revision")).asset
    }
    /** Back to the original. */
    suspend fun dropEdit(org: String, id: String, revision: Int): Asset = send<EditedPhoto>("DELETE", "${at(org)}/photos/assets/${enc(id)}/edit?revision=$revision").asset
    private suspend fun update(org: String, ids: List<String>, what: JsonObjectBuilder.() -> Unit) = many(ids) { some ->
        val body = buildJsonObject { put("assetIds", json.encodeToJsonElement(ListSerializer(serializer<String>()), some)); what() }
        send<Updated>("POST", "${at(org)}/photos/assets:update", body.toString().toRequestBody(JSON)).let { u -> Did(u.assets.map { it.id }, u.refused.size) }
    }

    // Albums

    suspend fun albums(org: String): List<Album> = get("${at(org)}/photos/albums")
    suspend fun album(org: String, id: String): Album = get("${at(org)}/photos/albums/${enc(id)}")
    suspend fun albumAssets(org: String, id: String, cursor: String?): AssetList = call("GET", "${at(org)}/photos/albums/${enc(id)}/assets${page(cursor)}", AssetList.serializer())
    suspend fun makeAlbum(org: String, name: String): Album = send("POST", "${at(org)}/photos/albums", fields("name" to name))
    suspend fun renameAlbum(org: String, id: String, name: String): Album = send("PATCH", "${at(org)}/photos/albums/${enc(id)}", fields("name" to name))
    /** The album, never its photos. */
    suspend fun deleteAlbum(org: String, id: String) { raw("DELETE", "${at(org)}/photos/albums/${enc(id)}") { } }
    /** What was in it already is in neither list. */
    suspend fun addToAlbum(org: String, id: String, assets: List<String>): Did = many(assets) { some ->
        send<Added>("POST", "${at(org)}/photos/albums/${enc(id)}/assets", ids(some)).let { Did(it.added, it.refused.size) }
    }
    suspend fun removeFromAlbum(org: String, id: String, assets: List<String>): Did = many(assets) { some ->
        send<Removed>("POST", "${at(org)}/photos/albums/${enc(id)}/assets:remove", ids(some)).let { Did(it.removed, some.size - it.removed.size) }
    }
    /** A link to some photos. Its key is only in this answer, and stands after the # of its address, which no server is sent. @param until an ISO time, null for ever */
    suspend fun makeLink(org: String, assets: List<String>, password: String?, until: String?): MadeLink = send("POST", "${at(org)}/photos/shared-links", buildJsonObject {
        put("assetIds", json.encodeToJsonElement(ListSerializer(serializer<String>()), assets))
        if (password != null) put("password", password)
        if (until != null) put("expiresAt", until)
    }.toString().toRequestBody(JSON))
    fun file(org: String, assetId: String, part: String): String = url("${at(org)}/photos/assets/${enc(assetId)}/$part")

    // Uploads

    suspend fun uploadWhole(org: String, library: String, body: RequestBody, headers: Map<String, String>): UploadedAsset =
        send("POST", "${at(org)}/photos/libraries/${enc(library)}/assets", body, headers)
    suspend fun uploadStart(org: String, library: String, file: NewUpload): Started =
        send("POST", "${at(org)}/photos/libraries/${enc(library)}/uploads", json.encodeToString(NewUpload.serializer(), file).toRequestBody(JSON))
    suspend fun upload(org: String, id: String): Upload = get("${at(org)}/photos/uploads/${enc(id)}")
    suspend fun uploadLinks(org: String, id: String, parts: List<Int>): Links =
        send("POST", "${at(org)}/photos/uploads/${enc(id)}/links", """{"parts":$parts}""".toRequestBody(JSON))
    suspend fun uploadSend(org: String, id: String, offset: Long, bytes: RequestBody): Upload =
        send("PUT", "${at(org)}/photos/uploads/${enc(id)}/content?offset=$offset", bytes)
    suspend fun uploadComplete(org: String, id: String, checksum: String): Upload =
        send("POST", "${at(org)}/photos/uploads/${enc(id)}:complete", fields("checksum" to checksum))

    companion object {
        /** A PixelRoll on this machine, for tests; an emulator's name for it too. */
        private val LOCAL = setOf("localhost", "127.0.0.1", "10.0.2.2")
        private val NEEDS_BODY = setOf("POST", "PUT", "PATCH")
        private val EMPTY = ByteArray(0).toRequestBody()
        val JSON = "application/json".toMediaType()
        const val PROVE_MOST = 20
        fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
        private fun at(org: String) = "/v1/organizations/${enc(org)}"
        private fun fields(vararg f: Pair<String, String>): RequestBody = JsonObject(f.associate { it.first to JsonPrimitive(it.second) }).toString().toRequestBody(JSON)
        private fun page(cursor: String?) = cursor?.let { "?cursor=${enc(it)}" } ?: ""
        /** The server takes so many at once, for what it can undo and what it cannot. */
        private const val AT_ONCE = 100
        private suspend fun many(ids: List<String>, ask: suspend (List<String>) -> Did): Did =
            ids.chunked(AT_ONCE).fold(Did(emptyList(), 0)) { so, some -> ask(some).let { Did(so.done + it.done, so.refused + it.refused) } }
        private fun ids(ids: List<String>): RequestBody = buildJsonObject { put("assetIds", json.encodeToJsonElement(ListSerializer(serializer<String>()), ids)) }.toString().toRequestBody(JSON)
    }
}
