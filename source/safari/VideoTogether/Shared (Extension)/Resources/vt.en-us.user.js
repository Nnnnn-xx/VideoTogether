// ==UserScript==
// @name         Video Together 一起看视频
// @namespace    https://2gether.video/
// @version      1795877119
// @description  Watch video together 一起看视频
// @author       maggch@outlook.com
// @match        *://*/*
// @icon         https://2gether.video/icon/favicon-32x32.png
// @grant        none
// ==/UserScript==

(function () {
    try {
        // this attribute will break the cloudflare turnstile
        document.currentScript.removeAttribute("cachedvt")
        document.currentScript.remove()
    } catch { }
    const language = 'en-us'
    const vtRuntime = `extension`;
    const realUrlCache = {}
    const m3u8ContentCache = {}

    const Var = {
        isThisMemberLoading: false,
        cdnConfig: undefined,
    }

    let inDownload = false;
    let isDownloading = false;

    let roomUuid = null;

    const lastRunQueue = []
    // request can only be called up to 10 times in 5 seconds
    const periodSec = 5;
    const timeLimitation = 15;
    const textVoiceAudio = document.createElement('audio');

    const encodedChinaCdnA = 'https://videotogether.oss-cn-hangzhou.aliyuncs.com'
    function getCdnPath(encodedCdn, path) {
        const cdn = encodedCdn.startsWith('https') ? encodedCdn : atob(encodedCdn);
        return `${cdn}/${path}`;
    }
    async function getCdnConfig(encodedCdn) {
        if (Var.cdnConfig != undefined) {
            return Var.cdnConfig;
        }
        return extension.Fetch(getCdnPath(encodedCdn, 'release/cdn-config.json')).then(r => r.json()).then(config => Var.cdnConfig = config).then(() => Var.cdnConfig)
    }
    async function getEasyShareHostChina() {
        return getCdnConfig(encodedChinaCdnA).then(c => c.easyShareHostChina)
    }
    async function getApiHostChina() {
        const encodedHost = await getCdnConfig(encodedChinaCdnA).then(c => c.apiHostChina)
        return encodedHost.startsWith('https') ? encodedHost : atob(encodedHost);
    }

    let trustedPolicy = undefined;
    function updateInnnerHTML(e, html) {
        try {
            e.innerHTML = html;
        } catch {
            if (trustedPolicy == undefined) {
                trustedPolicy = trustedTypes.createPolicy('videoTogetherExtensionVtJsPolicy', {
                    createHTML: (string) => string,
                    createScript: (string) => string,
                    createScriptURL: (url) => url
                });
            }
            e.innerHTML = trustedPolicy.createHTML(html);
        }
    }

    function getDurationStr(duration) {
        try {
            let d = parseInt(duration);
            let str = ""
            let units = [" Sec ", " Min ", " Hr "]
            for (let i in units) {
                if (d > 0) {
                    str = d % 60 + units[i] + str;
                }
                d = Math.floor(d / 60)
            }
            return str;
        } catch {
            return "N/A"
        }
    }

    function downloadEnabled() {
        try {
            if (window.VideoTogetherDownload == 'disabled') {
                return false;
            }
            const type = VideoTogetherStorage.UserscriptType
            return parseInt(window.VideoTogetherStorage.LoaddingVersion) >= 1694758378
                && (type == "Chrome" || type == "Safari" || type == "Firefox")
                && !isDownloadBlackListDomain()
        } catch {
            return false;
        }
    }

    function isM3U8(textContent) {
        return textContent.trim().startsWith('#EXTM3U');
    }
    function isMasterM3u8(textContent) {
        return textContent.includes('#EXT-X-STREAM-INF:');
    }

    function getFirstMediaM3U8(m3u8Content, m3u8Url) {
        if (!isMasterM3u8(m3u8Content)) {
            return null;
        }
        const lines = m3u8Content.split('\n');

        for (const line of lines) {
            const trimmedLine = line.trim();
            if (trimmedLine && !trimmedLine.startsWith('#') && trimmedLine != "") {
                return new URL(trimmedLine, m3u8Url);
            }
        }
        return null;
    }

    function startDownload(_vtArgM3u8Url, _vtArgM3u8Content, _vtArgM3u8Urls, _vtArgTitle, _vtArgPageUrl) {
        /*//*/
(async function () {

    function extractExtXKeyUrls(m3u8Content, baseUrl) {
        const uris = [];
        const lines = m3u8Content.split('\n');

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();

            if (line.startsWith('#EXT-X-')) {
                const match = line.match(/URI="(.*?)"/);

                if (match && match[1]) {
                    let uri = match[1];

                    // Ignore data: URIs as they don't need to be downloaded
                    if (uri.startsWith('data:')) {
                        continue;
                    }

                    // If the URI is not absolute, make it so by combining with the base URL.
                    if (!uri.startsWith('http://') && !uri.startsWith('https://')) {
                        uri = new URL(uri, baseUrl).href;
                    }

                    uris.push(uri);
                }
            }
        }

        return uris;
    }

    async function timeoutAsyncRead(reader, timeout) {
        const timer = new Promise((_, rej) => {
            const id = setTimeout(() => {
                reader.cancel();
                rej(new Error('Stream read timed out'));
            }, timeout);
        });

        return Promise.race([
            reader.read(),
            timer
        ]);
    }

    function generateUUID() {
        if (crypto.randomUUID != undefined) {
            return crypto.randomUUID();
        }
        return ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
            (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
        );
    }

    window.updateM3u8Status = async function updateM3u8Status(m3u8Url, status) {
        // 0 downloading  1 completed 2 deleting
        let m3u8mini = await readFromIndexedDB('m3u8s-mini', m3u8Url);
        m3u8mini.status = status
        await saveToIndexedDB('m3u8s-mini', m3u8Url, m3u8mini);
    }

    async function saveM3u8(m3u8Url, m3u8Content) {
        await saveToIndexedDB('m3u8s', m3u8Url,
            {
                data: m3u8Content,
                title: vtArgTitle,
                pageUrl: vtArgPageUrl,
                m3u8Url: m3u8Url,
                m3u8Id: m3u8Id,
                status: 0
            }
        )

    }

    async function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = function (event) {
                resolve(event.target.result);
            };
            reader.onerror = function (event) {
                reject(new Error("Failed to read blob"));
            };
            reader.readAsDataURL(blob);
        });
    }

    async function saveBlob(table, url, blob) {
        return new Promise(async (res, rej) => {
            try {
                const dataUrl = await blobToDataUrl(blob);
                await saveToIndexedDB(table, url, {
                    data: dataUrl,
                    m3u8Url: downloadM3u8Url,
                    m3u8Id: m3u8Id,
                })
                res();
            } catch (e) {
                rej(e);
            }
        })
    }

    window.regexMatchKeys = function regexMatchKeys(table, regex) {
        const queryId = generateUUID()
        return new Promise((res, rej) => {
            window.postMessage({
                source: "VideoTogether",
                type: 2005,
                data: {
                    table: table,
                    regex: regex,
                    id: queryId
                }
            }, '*')
            regexCallback[queryId] = (data) => {
                try {
                    res(data)
                } catch { rej() }
            }
        })
    }

    saveToIndexedDBThreads = 1;
    window.saveToIndexedDB = async function saveToIndexedDB(table, key, data) {
        while (saveToIndexedDBThreads < 1) {
            await new Promise(r => setTimeout(r, 100));
        }
        saveToIndexedDBThreads--;
        const queryId = generateUUID();
        return new Promise((res, rej) => {
            data.saveTime = Date.now()
            window.postMessage({
                source: "VideoTogether",
                type: 2001,
                data: {
                    table: table,
                    key: key,
                    data: data,
                    id: queryId,
                }
            }, '*')
            data = null;
            saveCallback[queryId] = (error) => {
                saveToIndexedDBThreads++;
                if (error === 0) {
                    res(0)
                } else {
                    rej(error)
                }
            }
        })
    }

    window.iosDeleteByPrefix = async function iosDeleteByPrefix(prefix) {
        const queryId = generateUUID();
        return new Promise((res, rej) => {
            window.postMessage({
                source: "VideoTogether",
                type: 3010,
                data: {
                    prefix: prefix,
                    id: queryId,
                }
            }, '*')
            deleteByPrefix[queryId] = (error) => {
                if (error === 0) {
                    res(0)
                } else {
                    rej(error)
                }
            }
        })
    }

    let readCallback = {}
    let regexCallback = {}
    let deleteCallback = {}
    let saveCallback = {}
    let deleteByPrefix = {}

    window.addEventListener('message', async e => {
        if (e.data.source == "VideoTogether") {
            switch (e.data.type) {
                case 2003: {
                    saveCallback[e.data.data.id](e.data.data.error)
                    saveCallback[e.data.data.id] = undefined
                    break;
                }
                case 2004: {
                    readCallback[e.data.data.id](e.data.data.data)
                    readCallback[e.data.data.id] = undefined;
                    break;
                }
                case 2006: {
                    regexCallback[e.data.data.id](e.data.data.data)
                    regexCallback[e.data.data.id] = undefined;
                    break;
                }
                case 2008: {
                    deleteCallback[e.data.data.id](e.data.data.error);
                    deleteCallback[e.data.data.id] = undefined;
                    break;
                }
                case 3011: {
                    deleteByPrefix[e.data.data.id](e.data.data.error);
                    deleteByPrefix[e.data.data.id] = undefined;
                    break;
                }
                case 2010: {
                    console.log(e.data.data.data);
                    break;
                }
            }
        }
    })
    window.requestStorageEstimate = function requestStorageEstimate() {
        window.postMessage({
            source: "VideoTogether",
            type: 2009,
            data: {}
        }, '*')
    }
    window.deleteFromIndexedDB = function deleteFromIndexedDB(table, key) {
        const queryId = generateUUID()
        window.postMessage({
            source: "VideoTogether",
            type: 2007,
            data: {
                id: queryId,
                table: table,
                key: key,
            }
        }, '*')
        return new Promise((res, rej) => {
            deleteCallback[queryId] = (error) => {
                if (error === 0) {
                    res(true);
                } else {
                    rej(error);
                }
            }
        })
    }

    window.readFromIndexedDB = function readFromIndexedDB(table, key) {
        const queryId = generateUUID();

        window.postMessage({
            source: "VideoTogether",
            type: 2002,
            data: {
                table: table,
                key: key,
                id: queryId,
            }
        }, '*')
        return new Promise((res, rej) => {
            readCallback[queryId] = (data) => {
                try {
                    res(data);
                } catch {
                    rej()
                }
            }
        })
    }

    if (window.videoTogetherExtension === undefined) {
        return;
    }
    if (window.location.hostname == 'local.2gether.video') {
        return;
    }
    let vtArgM3u8Url = undefined;
    let vtArgM3u8Content = undefined;
    let vtArgM3u8Urls = undefined;
    let vtArgTitle = undefined;
    let vtArgPageUrl = undefined;
    try {
        vtArgM3u8Url = _vtArgM3u8Url;
        vtArgM3u8Content = _vtArgM3u8Content;
        vtArgM3u8Urls = _vtArgM3u8Urls;
        vtArgTitle = _vtArgTitle;
        vtArgPageUrl = _vtArgPageUrl;
    } catch {
        return;
    }

    const m3u8Id = generateUUID()
    const m3u8IdHead = `-m3u8Id-${m3u8Id}-end-`
    const downloadM3u8Url = vtArgM3u8Url;
    const numThreads = 10;
    let lastTotalBytes = 0;
    let totalBytes = 0;
    let failedUrls = []
    let urls = vtArgM3u8Urls
    let successCount = 0;
    videoTogetherExtension.downloadPercentage = 0;

    const m3u8Key = m3u8IdHead + downloadM3u8Url
    if (downloadM3u8Url === undefined) {
        return;
    }

    await saveM3u8(m3u8Key, vtArgM3u8Content)

    const otherUrl = extractExtXKeyUrls(vtArgM3u8Content, downloadM3u8Url);
    const totalCount = urls.length + otherUrl.length;

    console.log(otherUrl);

    await downloadInParallel('future', otherUrl, numThreads);

    setInterval(function () {
        videoTogetherExtension.downloadSpeedMb = (totalBytes - lastTotalBytes) / 1024 / 1024;
        lastTotalBytes = totalBytes;
    }, 1000);

    await downloadInParallel('videos', urls, numThreads);
    await updateM3u8Status(m3u8Key, 1)
    async function fetchWithSpeedTracking(url) {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();
        }, 20000);

        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(timer)
        if (!response.body) {
            throw new Error("ReadableStream not yet supported in this browser.");
        }

        const contentType = response.headers.get("Content-Type") || "application/octet-stream";

        const reader = response.body.getReader();
        let chunks = [];

        async function readStream() {
            const { done, value } = await timeoutAsyncRead(reader, 60000);
            if (done) {
                return;
            }

            if (value) {
                chunks.push(value);
                totalBytes += value.length;
            }

            // Continue reading the stream
            return await readStream();
        }
        await readStream();
        const blob = new Blob(chunks, { type: contentType });
        chunks = null;
        return blob;
    }

    async function downloadWorker(table, urls, index, step, total) {
        if (index >= total) {
            return;
        }

        const url = urls[index];
        try {
            let blob = await fetchWithSpeedTracking(url);
            await saveBlob(table, m3u8IdHead + url, blob);
            blob = null;
            successCount++;
            videoTogetherExtension.downloadPercentage = Math.floor((successCount / totalCount) * 100)
            console.log('download ts:', table, index, 'of', total);
        } catch (e) {
            await new Promise(r => setTimeout(r, 2000));
            failedUrls.push(url);
            console.error(e);
        }

        // Pick up the next work item
        await downloadWorker(table, urls, index + step, step, total);
    }

    async function downloadInParallel(table, urls, numThreads) {
        const total = urls.length;

        // Start numThreads download workers
        const promises = Array.from({ length: numThreads }, (_, i) => {
            return downloadWorker(table, urls, i, numThreads, total);
        });

        await Promise.all(promises);
        if (failedUrls.length != 0) {
            urls = failedUrls;
            failedUrls = [];
            await downloadInParallel(table, urls, numThreads);
        }
    }
})()
//*/
    }

    function isLimited() {
        while (lastRunQueue.length > 0 && lastRunQueue[0] < Date.now() / 1000 - periodSec) {
            lastRunQueue.shift();
        }
        if (lastRunQueue.length > timeLimitation) {
            console.error("limited")
            return true;
        }
        lastRunQueue.push(Date.now() / 1000);
        return false;
    }

    function getVideoTogetherStorage(key, defaultVal) {
        try {
            if (window.VideoTogetherStorage == undefined) {
                return defaultVal
            } else {
                if (window.VideoTogetherStorage[key] == undefined) {
                    return defaultVal
                } else {
                    return window.VideoTogetherStorage[key];
                }
            }
        } catch { return defaultVal }
    }

    function getEnableTextMessage() {
        return getVideoTogetherStorage('EnableTextMessage', true);
    }

    // TTS 开关（默认关闭）。未开启时既不朗读，也不显示任何语音相关提示
    function isTtsEnabled() {
        return getVideoTogetherStorage('PublicEnableTTS', false) === true;
    }

    function getEnableMiniBar() {
        return getVideoTogetherStorage('EnableMiniBar', true);
    }

    function skipIntroLen() {
        try {
            let len = parseInt(window.VideoTogetherStorage.SkipIntroLength);
            if (window.VideoTogetherStorage.SkipIntro && !isNaN(len)) {
                return len;
            }
        } catch { }
        return 0;
    }

    function isEmpty(s) {
        try {
            return s.length == 0;
        } catch {
            return true;
        }
    }

    function emptyStrIfUdf(s) {
        return s == undefined ? "" : s;
    }

    let isDownloadBlackListDomainCache = undefined;
    function isDownloadBlackListDomain() {
        if (window.location.protocol != 'http:' && window.location.protocol != 'https:') {
            return true;
        }
        const domains = [
            'iqiyi.com', 'qq.com', 'youku.com',
            'bilibili.com', 'baidu.com', 'quark.cn',
            'aliyundrive.com', "115.com", "acfun.cn", "youtube.com",
        ];
        if (isDownloadBlackListDomainCache == undefined) {
            const hostname = window.location.hostname;
            isDownloadBlackListDomainCache = domains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
        }
        return isDownloadBlackListDomainCache;
    }

    let isEasyShareBlackListDomainCache = undefined;
    function isEasyShareBlackListDomain() {
        if (window.location.protocol != 'https:') {
            return true;
        }
        const domains = [
            'iqiyi.com', 'qq.com', 'youku.com',
            'bilibili.com', 'baidu.com', 'quark.cn',
            'aliyundrive.com', "115.com", "pornhub.com", "acfun.cn", "youtube.com",
            // --
            "missav.com", "nivod4.tv"
        ];
        if (isEasyShareBlackListDomainCache == undefined) {
            const hostname = window.location.hostname;
            isEasyShareBlackListDomainCache = domains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
        }
        return isEasyShareBlackListDomainCache;
    }

    function isEasyShareEnabled() {
        if (inDownload) {
            return false;
        }
        try {
            if (isWeb()) {
                return false;
            }
            if (isEasyShareBlackListDomain()) {
                return false;
            }
            return window.VideoTogetherEasyShare != 'disabled' && window.VideoTogetherStorage.EasyShare != false;
        } catch {
            return false;
        }
    }

    function isEasyShareMember() {
        try {
            return window.VideoTogetherEasyShareMemberSite == true;
        } catch {
            return false;
        }
    }

    function useMobileStyle(videoDom) {
        let isMobile = false;
        if (window.location.href.startsWith('https://m.bilibili.com/')) {
            isMobile = true;
        }
        if (!isMobile) {
            return;
        }
        document.body.childNodes.forEach(e => {
            try {
                if (e != videoDom && e.style && e.id != 'VideoTogetherWrapper') {
                    e.style.display = 'none'
                }
            } catch { }

        });
        videoDom.setAttribute('controls', true);
        videoDom.style.width = videoDom.style.height = "100%";
        videoDom.style.maxWidth = videoDom.style.maxHeight = "100%";
        videoDom.style.display = 'block';
        if (videoDom.parentElement != document.body) {
            document.body.appendChild(videoDom);
        }
    }

    const mediaUrlsCache = {}
    function extractMediaUrls(m3u8Content, m3u8Url) {
        if (mediaUrlsCache[m3u8Url] == undefined) {
            let lines = m3u8Content.split("\n");
            let mediaUrls = [];
            let base = undefined;
            try {
                base = new URL(m3u8Url);
            } catch { };
            for (let i = 0; i < lines.length; i++) {
                let line = lines[i].trim();
                if (line !== "" && !line.startsWith("#")) {
                    let mediaUrl = new URL(line, base);
                    mediaUrls.push(mediaUrl.href);
                }
            }
            mediaUrlsCache[m3u8Url] = mediaUrls;
        }
        return mediaUrlsCache[m3u8Url];
    }

    function fixedEncodeURIComponent(str) {
        return encodeURIComponent(str).replace(
            /[!'()*]/g,
            (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
        ).replace(/%20/g, '+');
    }

    function fixedDecodeURIComponent(str) {
        return decodeURIComponent(str.replace(/\+/g, ' '));
    }

    function isWeb() {
        try {
            let type = window.VideoTogetherStorage.UserscriptType;
            return type == 'website' || type == 'website_debug';
        } catch {
            return false;
        }
    }

    /**
     * @returns {Element}
     */
    function select(query) {
        // 面板还没挂载、或全屏切换的中间态 wrapper 可能不存在：返回 null 交给调用方判断，别在这里抛
        const pannel = window.videoTogetherFlyPannel;
        if (!pannel || !pannel.wrapper) return null;
        return pannel.wrapper.querySelector(query);
    }

    // 调试日志开关：默认静默，排查时在控制台执行 window.VT_DEBUG_LOG = true
    function debugLog(...args) {
        try {
            if (window.VT_DEBUG_LOG === true) console.log(...args);
        } catch { }
    }

    // 悬浮块拖拽：先折算成 top/left 定位，避免 bottom/right 与 top 同时存在把盒子撑开
    function attachFloatingDrag(el, handle, options) {
        if (!el || !handle) return;
        const opts = options || {};
        const ignoreSelector = opts.ignoreSelector || "";
        let dragging = false;
        let moved = false;
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;

        function isBlocked(e) {
            if (!ignoreSelector) return false;
            const path = e.composedPath ? e.composedPath() : [e.target];
            for (let i = 0; i < path.length; i++) {
                const node = path[i];
                if (node && node.matches && node.matches(ignoreSelector)) return true;
            }
            return false;
        }

        function clampValue(value, min, max) {
            return Math.min(max, Math.max(min, value));
        }

        function onPointerDown(e) {
            if (isBlocked(e)) return;
            const point = e.touches && e.touches[0] ? e.touches[0] : e;
            if (!point) return;
            const rect = el.getBoundingClientRect();
            el.style.top = rect.top + "px";
            el.style.left = rect.left + "px";
            el.style.bottom = "auto";
            el.style.right = "auto";
            if (opts.removeTransform !== false) {
                el.style.transform = "none";
            }
            startX = point.clientX;
            startY = point.clientY;
            startLeft = rect.left;
            startTop = rect.top;
            dragging = true;
            moved = false;
            el.classList.add("vt-dragging");
            document.addEventListener("pointermove", onPointerMove, true);
            document.addEventListener("pointerup", onPointerUp, true);
            document.addEventListener("pointercancel", onPointerUp, true);
        }

        function onPointerMove(e) {
            if (!dragging) return;
            const point = e.touches && e.touches[0] ? e.touches[0] : e;
            if (!point) return;
            const deltaX = point.clientX - startX;
            const deltaY = point.clientY - startY;
            if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) moved = true;
            const maxTop = Math.max(0, window.innerHeight - el.offsetHeight);
            const maxLeft = Math.max(0, window.innerWidth - el.offsetWidth);
            const snap = opts.snap || 0;
            const margin = opts.snapMargin == null ? 12 : opts.snapMargin;
            let nextTop = clampValue(startTop + deltaY, 0, maxTop);
            let nextLeft = clampValue(startLeft + deltaX, 0, maxLeft);
            // 靠近边缘时吸附过去，松手后不会停在离边一两个像素的尴尬位置
            if (snap > 0) {
                if (nextTop <= snap) nextTop = Math.min(margin, maxTop);
                else if (maxTop - nextTop <= snap) nextTop = Math.max(0, maxTop - margin);
                if (nextLeft <= snap) nextLeft = Math.min(margin, maxLeft);
                else if (maxLeft - nextLeft <= snap) nextLeft = Math.max(0, maxLeft - margin);
            }
            el.style.top = nextTop + "px";
            el.style.left = nextLeft + "px";
            if (typeof opts.onDrag === "function") opts.onDrag(point);
        }

        function onPointerUp() {
            if (!dragging) return;
            dragging = false;
            el.classList.remove("vt-dragging");
            document.removeEventListener("pointermove", onPointerMove, true);
            document.removeEventListener("pointerup", onPointerUp, true);
            document.removeEventListener("pointercancel", onPointerUp, true);
            if (typeof opts.onDragEnd === "function") opts.onDragEnd();
            if (moved) {
                // 拖动后浏览器还会补一个 click，吃掉它，免得"拖完顺手把面板点开了"
                const swallowClick = (ev) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                };
                handle.addEventListener("click", swallowClick, { capture: true, once: true });
            }
        }

        handle.addEventListener("pointerdown", onPointerDown);
        if (handle.style) handle.style.touchAction = "none";
    }


    function hide(e) {
        if (e) e.style.display = 'none';
    }

    function show(e) {
        if (e) e.style.display = null;
    }

    function isVideoLoadded(video) {
        try {
            if (isNaN(video.readyState)) {
                return true;
            }
            return video.readyState >= 3;
        } catch {
            return true;
        }
    }

    function isRoomProtected() {
        try {
            return window.VideoTogetherStorage == undefined || window.VideoTogetherStorage.PasswordProtectedRoom != false;
        } catch {
            return true;
        }
    }

    function changeMemberCount(c) {
        extension.ctxMemberCount = c;
        // 只更新面板那个（它自带图标位）；全屏条有自己的图标，写进去会变成两个 👥
        const panelCount = select('.vt-member-count');
        if (panelCount) {
            updateInnnerHTML(panelCount, String.fromCodePoint("0x1f465") + " " + c);
        }
    }

    function dsply(e, _show = true) {
        _show ? show(e) : hide(e);
    }

    async function isAudioVolumeRO() {
        let a = new Audio();
        a.volume = 0.5;
        return new Promise(r => setTimeout(() => {
            r(!(a.volume == 0.5))
        }, 1));
    }

    const Global = {
        inited: false,
        NativePostMessageFunction: null,
        NativeAttachShadow: null,
        NativeFetch: null
    }

    function AttachShadow(e, options) {
        try {
            return e.attachShadow(options);
        } catch (err) {
            GetNativeFunction();
            return Global.NativeAttachShadow.call(e, options);
        }
    }

    function GetNativeFunction() {
        if (Global.inited) {
            return;
        }
        Global.inited = true;
        let temp = document.createElement("iframe");
        hide(temp);
        document.body.append(temp);
        Global.NativePostMessageFunction = temp.contentWindow.postMessage;
        Global.NativeAttachShadow = temp.contentWindow.Element.prototype.attachShadow;
        Global.NativeFetch = temp.contentWindow.fetch;
        temp.remove();
    }

    function PostMessage(window, data) {
        if (/\{\s+\[native code\]/.test(Function.prototype.toString.call(window.postMessage))) {
            window.postMessage(data, "*");
        } else {
            GetNativeFunction();
            Global.NativePostMessageFunction.call(window, data, "*");
        }
    }

    async function Fetch(url, init) {
        if (/\{\s+\[native code\]/.test(Function.prototype.toString.call(window.fetch))) {
            return await fetch(url, init);
        } else {
            GetNativeFunction();
            return await Global.NativeFetch.call(window, url, init);
        }
    }

    function sendMessageToTop(type, data) {
        PostMessage(window.top, {
            source: "VideoTogether",
            type: type,
            data: data
        });
    }

    function sendMessageToSelf(type, data) {
        PostMessage(window, {
            source: "VideoTogether",
            type: type,
            data: data
        });
    }

    function sendMessageTo(w, type, data) {
        PostMessage(w, {
            source: "VideoTogether",
            type: type,
            data: data
        });
    }

    function initRangeSlider(slider) {
        const min = slider.min
        const max = slider.max
        const value = slider.value

        slider.style.background = `linear-gradient(to right, #4f46e5 0%, #4f46e5 ${(value - min) / (max - min) * 100}%, #e0e3f3 ${(value - min) / (max - min) * 100}%, #e0e3f3 100%)`

        slider.addEventListener('input', function () {
            this.style.background = `linear-gradient(to right, #4f46e5 0%, #4f46e5 ${(this.value - this.min) / (this.max - this.min) * 100}%, #e0e3f3 ${(this.value - this.min) / (this.max - this.min) * 100}%, #e0e3f3 100%)`
        });
    }

    function WSUpdateRoomRequest(name, password, url, playbackRate, currentTime, paused, duration, localTimestamp, m3u8Url) {
        return {
            "method": "/room/update",
            "data": {
                "tempUser": extension.tempUser,
                "password": password,
                "name": name,
                "playbackRate": playbackRate,
                "currentTime": currentTime,
                "paused": paused,
                "url": url,
                "lastUpdateClientTime": localTimestamp,
                "duration": duration,
                "protected": isRoomProtected(),
                "videoTitle": extension.isMain ? document.title : extension.videoTitle,
                "sendLocalTimestamp": Date.now() / 1000,
                "m3u8Url": m3u8Url
            }
        }
    }

    function WSJoinRoomRequest(name, password) {
        return {
            "method": "/room/join",
            "data": {
                "password": password,
                "name": name,
            }
        }
    }

    function WsUpdateMemberRequest(name, password, isLoadding, currentUrl) {
        return {
            "method": "/room/update_member",
            "data": {
                "password": password,
                "roomName": name,
                "sendLocalTimestamp": Date.now() / 1000,
                "userId": extension.tempUser,
                "isLoadding": isLoadding,
                "currentUrl": currentUrl
            }
        }
    }

    function popupError(msg) {
        let x = select("#snackbar");
        updateInnnerHTML(x, msg);
        x.className = "show";
        setTimeout(function () { x.className = x.className.replace("show", ""); }, 3000);
        let changeVoiceBtn = select('#changeVoiceBtn');
        if (changeVoiceBtn != undefined) {
            changeVoiceBtn.onclick = () => {
                windowPannel.ShowTxtMsgTouchPannel();
            }
        }
    }

    async function waitForRoomUuid(timeout = 10000) {
        return new Promise((res, rej) => {
            let id = setInterval(() => {
                if (roomUuid != null) {
                    res(roomUuid);
                    clearInterval(id);
                }
            }, 200)
            setTimeout(() => {
                clearInterval(id);
                rej(null);
            }, timeout);
        });
    }

    class Room {
        constructor() {
            this.currentTime = null;
            this.duration = null;
            this.lastUpdateClientTime = null;
            this.lastUpdateServerTime = null;
            this.name = null;
            this.paused = null;
            this.playbackRate = null;
            this.protected = null;
            this.timestamp = null;
            this.url = null;
            this.videoTitle = null;
            this.waitForLoadding = null;
        }
    }

    // 本端发出的消息 id：由真正持有 socket 的那一层记账，回包按 id 认领归属。
    // 以前判归属靠「谁的 currentSendingMsgId 撞上就算谁的」，可全屏聊天条可能长在子 frame 里、
    // 消息却由顶层收发，那一层永远撞不上，自己发的消息就被记成了别人的。
    // 顺带解决连发两条时单槽位被后一条覆盖的问题。
    const selfMsgIds = new Set();
    const SELF_MSG_ID_LIMIT = 100;
    function markSelfMsgId(id) {
        if (id == undefined || id === null) return;
        selfMsgIds.add(id);
        while (selfMsgIds.size > SELF_MSG_ID_LIMIT) {
            selfMsgIds.delete(selfMsgIds.values().next().value);
        }
    }
    function isSelfMsgId(id) {
        return id != undefined && selfMsgIds.has(id);
    }

    const WS = {
        _socket: null,
        _lastConnectTime: 0,
        _connectTimeout: 10,
        _expriedTime: 5,
        _lastUpdateTime: 0,
        _lastErrorMessage: null,
        _lastRoom: new Room(),
        _connectedToService: false,
        isOpen() {
            try {
                return this._socket.readyState = 1 && this._connectedToService;
            } catch { return false; }
        },
        async connect() {
            if (this._socket != null) {
                try {
                    if (this._socket.readyState == 1) {
                        return;
                    }
                    if (this._socket.readyState == 0
                        && this._lastConnectTime + this._connectTimeout > Date.now() / 1000) {
                        return;
                    }
                } catch { }
            }
            debugLog('ws connect');
            this._lastConnectTime = Date.now() / 1000
            this._connectedToService = false;
            try {
                this.disconnect()
                this._socket = new WebSocket(`wss://${extension.video_together_host.replace("https://", "")}/ws?language=${language}`);
                this._socket.onmessage = async e => {
                    let lines = e.data.split('\n');
                    for (let i = 0; i < lines.length; i++) {
                        try {
                            await this.onmessage(lines[i]);
                        } catch (err) { debugLog(err, lines[i]) }
                    }
                }
            } catch { }
        },
        async onmessage(str) {
            data = JSON.parse(str);
            if (data['errorMessage'] != null) {
                this._lastUpdateTime = Date.now() / 1000;
                this._lastErrorMessage = data['errorMessage'];
                this._lastRoom = null;
                return;
            }
            this._lastErrorMessage = null;
            if (data['method'] == "/room/join") {
                this._joinedName = data['data']['name'];
            }
            if (data['method'] == "/room/join" || data['method'] == "/room/update" || data['method'] == "/room/update_member") {
                this._connectedToService = true;
                this._lastRoom = Object.assign(data['data'], Room);
                this._lastUpdateTime = Date.now() / 1000;

                if (extension.role == extension.RoleEnum.Member) {
                    if (!isLimited()) {
                        extension.ScheduledTask();
                    }
                }
                if (extension.role == extension.RoleEnum.Master && data['method'] == "/room/update_member") {
                    if (!isLimited()) {
                        extension.setWaitForLoadding(this._lastRoom.waitForLoadding);
                        extension.ScheduledTask();
                    }
                }
            }
            if (data['method'] == 'replay_timestamp') {
                sendMessageToTop(MessageType.TimestampV2Resp, { ts: Date.now() / 1000, data: data['data'] })
            }
            if (data['method'] == 'url_req') {
                extension.UrlRequest(data['data'].m3u8Url, data['data'].idx, data['data'].origin)
            }
            if (data['method'] == 'url_resp') {
                realUrlCache[data['data'].origin] = data['data'].real;
            }
            if (data['method'] == 'm3u8_req') {
                content = extension.GetM3u8Content(data['data'].m3u8Url);
                WS.m3u8ContentResp(data['data'].m3u8Url, content);
            }
            if (data['method'] == 'm3u8_resp') {
                m3u8ContentCache[data['data'].m3u8Url] = data['data'].content;
            }
            if (data['method'] == 'send_txtmsg' && getEnableTextMessage()) {
                const msgId = data['data'].id;
                const isSelf = isSelfMsgId(msgId);
                // TTS 未开启时不提示「修改语音包」，避免被误认为语音消息
                if (!isSelf && isTtsEnabled()) {
                    popupError("VideoTogether: New Messages (<a id='changeVoiceBtn' style='color:inherit' href='#''>Change Voice</a>)");
                }
                // 历史只在这一层落盘：socket 只有一条，房间名和归属在这里都是确定的。
                // 各 frame 的回调只负责渲染，否则子 frame 会拿自己的空房间名再存一份。
                const parsed = parseMessage(data['data'].msg);
                addMessageToHistory(extension.roomName || DEFAULT_ROOM_ID, parsed.sender, parsed.content, isSelf).catch(() => { });
                sendMessageToTop(MessageType.GotTxtMsg, { id: msgId, msg: data['data'].msg, self: isSelf });
            }
        },
        getRoom() {
            if (this._lastUpdateTime + this._expriedTime > Date.now() / 1000) {
                if (this._lastErrorMessage != null) {
                    throw new Error(this._lastErrorMessage);
                }
                return this._lastRoom;
            }
        },
        async send(data) {
            try {
                this._socket.send(JSON.stringify(data));
            } catch { }
        },
        async updateRoom(name, password, url, playbackRate, currentTime, paused, duration, localTimestamp, m3u8Url) {
            // TODO localtimestamp
            this.send(WSUpdateRoomRequest(name, password, url, playbackRate, currentTime, paused, duration, localTimestamp, m3u8Url));
        },
        async urlReq(m3u8Url, idx, origin) {
            this.send({
                "method": "url_req",
                "data": {
                    "m3u8Url": m3u8Url,
                    "idx": idx,
                    "origin": origin
                }
            })
        },
        async urlResp(origin, real) {
            this.send({
                "method": "url_resp",
                "data": {
                    "origin": origin,
                    "real": real,
                }
            })
        },
        async m3u8ContentReq(m3u8Url) {
            this.send({
                "method": "m3u8_req",
                "data": {
                    "m3u8Url": m3u8Url,
                }
            })
        },
        async sendTextMessage(id, msg) {
            // 自己发出的 id 在本端记账，回包才能认领「这条是我的」（见 selfMsgIds）
            markSelfMsgId(id);
            this.send({
                "method": "send_txtmsg",
                "data": {
                    "msg": msg,
                    "id": id,
                    // 关掉 TTS 时不带 voiceId：服务端就不会为这条消息合成音频（合成结果本来也没人消费），省配额；消息本身照发
                    "voiceId": isTtsEnabled() ? getVideoTogetherStorage('PublicReechoVoiceId', "") : ""
                }
            })
        },
        async m3u8ContentResp(m3u8Url, content) {
            this.send({
                "method": "m3u8_resp",
                "data": {
                    "m3u8Url": m3u8Url,
                    "content": content
                }
            })
        },
        async updateMember(name, password, isLoadding, currentUrl) {
            this.send(WsUpdateMemberRequest(name, password, isLoadding, currentUrl));
        },
        _joinedName: null,
        async joinRoom(name, password) {
            if (name == this._joinedName) {
                return;
            }
            this.send(WSJoinRoomRequest(name, password));
        },
        async disconnect() {
            if (this._socket != null) {
                try {
                    this._socket.close();
                } catch { }
            }
            this._joinedName = null;
            this._socket = null;
        }
    }

    const VoiceStatus = {
        STOP: 1,
        CONNECTTING: 5,
        MUTED: 2,
        UNMUTED: 3,
        ERROR: 4
    }

    const Voice = {
        _status: VoiceStatus.STOP,
        _errorMessage: "",
        _rname: "",
        _mutting: false,
        get errorMessage() {
            return this._errorMessage;
        },
        set errorMessage(m) {
            this._errorMessage = m;
            updateInnnerHTML(select("#snackbar"), m);
            let voiceConnErrBtn = select('#voiceConnErrBtn');
            if (voiceConnErrBtn != undefined) {
                voiceConnErrBtn.onclick = () => {
                    alert('If you have installed uBlock and other adblock extensions, please disable those extensions and try again.')
                }
            }
        },
        set status(s) {
            this._status = s;
            let micBtn = select('#micBtn');
            let audioBtn = select('#audioBtn');
            let callBtn = select("#callBtn");
            let callConnecting = select("#callConnecting");
            let callErrorBtn = select("#callErrorBtn");
            dsply(callConnecting, s == VoiceStatus.CONNECTTING);
            dsply(callBtn, s == VoiceStatus.STOP);
            let inCall = (VoiceStatus.UNMUTED == s || VoiceStatus.MUTED == s);
            dsply(micBtn, inCall);
            dsply(audioBtn, inCall);
            dsply(callErrorBtn, s == VoiceStatus.ERROR);
            let exitCallBtn = select("#exitCallBtn");
            dsply(exitCallBtn, inCall);
            switch (s) {
                case VoiceStatus.STOP:
                    break;
                case VoiceStatus.MUTED:
                    // 与喇叭同样：关闭/静音 = 安静态，并换成带斜杠的图标
                    micBtn.classList.remove('vt-icon-btn-active');
                    micBtn.setAttribute("aria-pressed", "true");
                    {
                        const slash = select('#micIconWithSlash');
                        const noSlash = select('#micIconNoSlash');
                        if (slash) { slash.style.display = ''; }
                        if (noSlash) { noSlash.style.display = 'none'; }
                    }
                    break;
                case VoiceStatus.UNMUTED:
                    micBtn.classList.add('vt-icon-btn-active');
                    micBtn.setAttribute("aria-pressed", "false");
                    {
                        const slash = select('#micIconWithSlash');
                        const noSlash = select('#micIconNoSlash');
                        if (slash) { slash.style.display = 'none'; }
                        if (noSlash) { noSlash.style.display = ''; }
                    }
                    break;
                case VoiceStatus.ERROR:
                    var x = select("#snackbar");
                    x.className = "show";
                    setTimeout(function () { x.className = x.className.replace("show", ""); }, 3000);
                    break;
                default:
                    break;
            }
        },
        get status() {
            return this._status;
        },
        _conn: null,
        set conn(conn) {
            this._conn = conn;
        },
        /**
         * @return {RTCPeerConnection}
         */
        get conn() {
            return this._conn
        },

        _stream: null,
        set stream(s) {
            this._stream = s;
        },
        /**
         * @return {MediaStream}
         */
        get stream() {
            return this._stream;
        },

        _noiseCancellationEnabled: true,
        set noiseCancellationEnabled(n) {
            this._noiseCancellationEnabled = n;
            if (this.inCall) {
                this.updateVoiceSetting(n);
            }
        },

        get noiseCancellationEnabled() {
            return this._noiseCancellationEnabled;
        },

        get inCall() {
            return this.status == VoiceStatus.MUTED || this.status == VoiceStatus.UNMUTED;
        },

        join: async function (name, rname, mutting = false) {
            Voice._rname = rname;
            Voice._mutting = mutting;
            let cancellingNoise = true;
            try {
                cancellingNoise = !(window.VideoTogetherStorage.EchoCancellation === false);
            } catch { }

            Voice.stop();
            Voice.status = VoiceStatus.CONNECTTING;
            this.noiseCancellationEnabled = cancellingNoise;
            let uid = generateUUID();
            let notNullUuid;
            try {
                notNullUuid = await waitForRoomUuid();
            } catch {
                Voice.errorMessage = "uuid is missing";
                Voice.status = VoiceStatus.ERROR;
                return;
            }
            const rnameRPC = fixedEncodeURIComponent(notNullUuid + "_" + rname);
            if (rnameRPC.length > 256) {
                Voice.errorMessage = "Room name too long";
                Voice.status = VoiceStatus.ERROR;
                return;
            }
            if (window.location.protocol != "https:" && window.location.protocol != 'file:') {
                Voice.errorMessage = "Only support https website";
                Voice.status = VoiceStatus.ERROR;
                return;
            }
            const unameRPC = fixedEncodeURIComponent(uid + ':' + Base64.encode(generateUUID()));
            let ucid = "";
            debugLog(rnameRPC, uid);
            const configuration = {
                bundlePolicy: 'max-bundle',
                rtcpMuxPolicy: 'require',
                sdpSemantics: 'unified-plan'
            };

            async function subscribe(pc) {
                var res = await rpc('subscribe', [rnameRPC, unameRPC, ucid]);
                if (res.error && typeof res.error === 'object' && typeof res.error.code === 'number' && [5002001, 5002002].indexOf(res.error.code) != -1) {
                    Voice.join("", Voice._rname, Voice._mutting);
                    return;
                }
                if (res.data) {
                    var jsep = JSON.parse(res.data.jsep);
                    if (jsep.type == 'offer') {
                        await pc.setRemoteDescription(jsep);
                        var sdp = await pc.createAnswer();
                        await pc.setLocalDescription(sdp);
                        await rpc('answer', [rnameRPC, unameRPC, ucid, JSON.stringify(sdp)]);
                    }
                }
                setTimeout(function () {
                    if (Voice.conn != null && pc === Voice.conn && Voice.status != VoiceStatus.STOP) {
                        subscribe(pc);
                    }
                }, 3000);
            }


            try {
                await start();
            } catch (e) {
                if (Voice.status == VoiceStatus.CONNECTTING) {
                    Voice.status = VoiceStatus.ERROR;
                    Voice.errorMessage = "Connection error (<a id='voiceConnErrBtn' style='color:inherit' href='#''>Help</a>)";
                }
            }

            if (Voice.status == VoiceStatus.CONNECTTING) {
                Voice.status = mutting ? VoiceStatus.MUTED : VoiceStatus.UNMUTED;
            }

            async function start() {

                let res = await rpc('turn', [unameRPC]);
                if (res.data && res.data.length > 0) {
                    configuration.iceServers = res.data;
                    configuration.iceTransportPolicy = 'relay';
                }

                Voice.conn = new RTCPeerConnection(configuration);

                Voice.conn.onicecandidate = ({ candidate }) => {
                    rpc('trickle', [rnameRPC, unameRPC, ucid, JSON.stringify(candidate)]);
                };

                Voice.conn.ontrack = (event) => {
                    debugLog("ontrack", event);

                    let stream = event.streams[0];
                    let sid = fixedDecodeURIComponent(stream.id);
                    let id = sid.split(':')[0];
                    // var name = Base64.decode(sid.split(':')[1]);
                    debugLog(id, uid);
                    if (id === uid) {
                        return;
                    }
                    event.track.onmute = (event) => {
                        debugLog("onmute", event);
                    };

                    let aid = 'peer-audio-' + id;
                    let el = select('#' + aid);
                    if (el) {
                        el.srcObject = stream;
                    } else {
                        el = document.createElement(event.track.kind)
                        el.id = aid;
                        el.srcObject = stream;
                        el.autoplay = true;
                        el.controls = false;
                        select('#peer').appendChild(el);
                    }
                };

                try {
                    const constraints = {
                        audio: {
                            echoCancellation: cancellingNoise,
                            noiseSuppression: cancellingNoise
                        },
                        video: false
                    };
                    Voice.stream = await navigator.mediaDevices.getUserMedia(constraints);
                } catch (err) {
                    if (Voice.status == VoiceStatus.CONNECTTING) {
                        Voice.errorMessage = "No microphone access";
                        Voice.status = VoiceStatus.ERROR;
                    }
                    return;
                }

                Voice.stream.getTracks().forEach((track) => {
                    track.enabled = !mutting;
                    Voice.conn.addTrack(track, Voice.stream);
                });

                await Voice.conn.setLocalDescription(await Voice.conn.createOffer());
                res = await rpc('publish', [rnameRPC, unameRPC, JSON.stringify(Voice.conn.localDescription)]);
                if (res.data) {
                    let jsep = JSON.parse(res.data.jsep);
                    if (jsep.type == 'answer') {
                        await Voice.conn.setRemoteDescription(jsep);
                        ucid = res.data.track;
                        await subscribe(Voice.conn);
                    }
                } else {
                    throw new Error('Unknown error');
                }
                Voice.conn.oniceconnectionstatechange = e => {
                    if (Voice.conn.iceConnectionState == "disconnected" || Voice.conn.iceConnectionState == "failed" || Voice.conn.iceConnectionState == "closed") {
                        Voice.errorMessage = "Connection lost";
                        Voice.status = VoiceStatus.ERROR;
                    } else {
                        if (Voice.status == VoiceStatus.ERROR) {
                            Voice.status = Voice._mutting ? VoiceStatus.MUTED : VoiceStatus.UNMUTED;
                        }
                    }
                }
            }

            async function rpc(method, params = [], retryTime = -1) {
                try {
                    const response = await window.videoTogetherExtension.Fetch(extension.video_together_host + "/kraken", "POST", { id: generateUUID(), method: method, params: params }, {
                        method: 'POST', // *GET, POST, PUT, DELETE, etc.
                        mode: 'cors', // no-cors, *cors, same-origin
                        cache: 'no-cache', // *default, no-cache, reload, force-cache, only-if-cached
                        credentials: 'omit', // include, *same-origin, omit
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        redirect: 'follow', // manual, *follow, error
                        referrerPolicy: 'no-referrer', // no-referrer, *client
                        body: JSON.stringify({ id: generateUUID(), method: method, params: params }) // body data type must match "Content-Type" header
                    });
                    return await response.json(); // parses JSON response into native JavaScript objects
                } catch (err) {
                    if (Voice.status == VoiceStatus.STOP) {
                        return;
                    }
                    if (retryTime == 0) {
                        throw err;
                    }
                    await new Promise(r => setTimeout(r, 1000));
                    return await rpc(method, params, retryTime - 1);
                }
            }
        },
        stop: () => {
            try {
                Voice.conn.getSenders().forEach(s => {
                    if (s.track) {
                        s.track.stop();
                    }
                });
            } catch (e) { };

            [...select('#peer').querySelectorAll("*")].forEach(e => e.remove());
            try {
                Voice.conn.close();
                delete Voice.conn;
            } catch { }
            try {
                Voice.stream.getTracks().forEach(function (track) {
                    track.stop();
                });
                delete Voice.stream;
            } catch { }
            Voice.status = VoiceStatus.STOP;
        },
        mute: () => {
            Voice.conn.getSenders().forEach(s => {
                if (s.track) {
                    s.track.enabled = false;
                }
            });
            Voice._mutting = true;
            Voice.status = VoiceStatus.MUTED;
        },
        unmute: () => {
            Voice.conn.getSenders().forEach(s => {
                if (s.track) {
                    s.track.enabled = true;
                }
            });
            Voice._mutting = false;
            Voice.status = VoiceStatus.UNMUTED;
        },
        updateVoiceSetting: async (cancellingNoise = false) => {
            const constraints = {
                audio: {
                    echoCancellation: cancellingNoise,
                    noiseSuppression: cancellingNoise
                },
                video: false
            };
            try {
                prevStream = Voice.stream;
                Voice.stream = await navigator.mediaDevices.getUserMedia(constraints);
                Voice.conn.getSenders().forEach(s => {
                    if (s.track) {
                        s.replaceTrack(Voice.stream.getTracks().find(t => t.kind == s.track.kind));
                    }
                })
                prevStream.getTracks().forEach(t => t.stop());
                delete prevStream;
            } catch (e) { debugLog(e); };
        }
    }

    function generateUUID() {
        if (crypto.randomUUID != undefined) {
            return crypto.randomUUID();
        }
        return ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c =>
            (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
        );
    }

    function generateTempUserId() {
        return generateUUID() + ":" + Date.now() / 1000;
    }

    /**
     *
     *  Base64 encode / decode
     *  http://www.webtoolkit.info
     *
     **/
    const Base64 = {

        // private property
        _keyStr: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="

        // public method for encoding
        , encode: function (input) {
            var output = "";
            var chr1, chr2, chr3, enc1, enc2, enc3, enc4;
            var i = 0;

            input = Base64._utf8_encode(input);

            while (i < input.length) {
                chr1 = input.charCodeAt(i++);
                chr2 = input.charCodeAt(i++);
                chr3 = input.charCodeAt(i++);

                enc1 = chr1 >> 2;
                enc2 = ((chr1 & 3) << 4) | (chr2 >> 4);
                enc3 = ((chr2 & 15) << 2) | (chr3 >> 6);
                enc4 = chr3 & 63;

                if (isNaN(chr2)) {
                    enc3 = enc4 = 64;
                }
                else if (isNaN(chr3)) {
                    enc4 = 64;
                }

                output = output +
                    this._keyStr.charAt(enc1) + this._keyStr.charAt(enc2) +
                    this._keyStr.charAt(enc3) + this._keyStr.charAt(enc4);
            } // Whend

            return output;
        } // End Function encode


        // public method for decoding
        , decode: function (input) {
            var output = "";
            var chr1, chr2, chr3;
            var enc1, enc2, enc3, enc4;
            var i = 0;

            input = input.replace(/[^A-Za-z0-9\+\/\=]/g, "");
            while (i < input.length) {
                enc1 = this._keyStr.indexOf(input.charAt(i++));
                enc2 = this._keyStr.indexOf(input.charAt(i++));
                enc3 = this._keyStr.indexOf(input.charAt(i++));
                enc4 = this._keyStr.indexOf(input.charAt(i++));

                chr1 = (enc1 << 2) | (enc2 >> 4);
                chr2 = ((enc2 & 15) << 4) | (enc3 >> 2);
                chr3 = ((enc3 & 3) << 6) | enc4;

                output = output + String.fromCharCode(chr1);

                if (enc3 != 64) {
                    output = output + String.fromCharCode(chr2);
                }

                if (enc4 != 64) {
                    output = output + String.fromCharCode(chr3);
                }

            } // Whend

            output = Base64._utf8_decode(output);

            return output;
        } // End Function decode


        // private method for UTF-8 encoding
        , _utf8_encode: function (string) {
            var utftext = "";
            string = string.replace(/\r\n/g, "\n");

            for (var n = 0; n < string.length; n++) {
                var c = string.charCodeAt(n);

                if (c < 128) {
                    utftext += String.fromCharCode(c);
                }
                else if ((c > 127) && (c < 2048)) {
                    utftext += String.fromCharCode((c >> 6) | 192);
                    utftext += String.fromCharCode((c & 63) | 128);
                }
                else {
                    utftext += String.fromCharCode((c >> 12) | 224);
                    utftext += String.fromCharCode(((c >> 6) & 63) | 128);
                    utftext += String.fromCharCode((c & 63) | 128);
                }

            } // Next n

            return utftext;
        } // End Function _utf8_encode

        // private method for UTF-8 decoding
        , _utf8_decode: function (utftext) {
            var string = "";
            var i = 0;
            var c, c1, c2, c3;
            c = c1 = c2 = 0;

            while (i < utftext.length) {
                c = utftext.charCodeAt(i);

                if (c < 128) {
                    string += String.fromCharCode(c);
                    i++;
                }
                else if ((c > 191) && (c < 224)) {
                    c2 = utftext.charCodeAt(i + 1);
                    string += String.fromCharCode(((c & 31) << 6) | (c2 & 63));
                    i += 2;
                }
                else {
                    c2 = utftext.charCodeAt(i + 1);
                    c3 = utftext.charCodeAt(i + 2);
                    string += String.fromCharCode(((c & 15) << 12) | ((c2 & 63) << 6) | (c3 & 63));
                    i += 3;
                }

            } // Whend

            return string;
        } // End Function _utf8_decode
    }

// 聊天记录存储 - 使用 window.getGM() 或 browser.storage.local (扩展) 或 GM (用户脚本) 或 localStorage (页面上下文)
// 聊天记录存储。统一成 get/set 两种方法：
// glue 暴露的对象只有 getValue/setValue（没有 get/set），以前直接调用会静默失败——
// 读取永远返回空、保存时抛错，聊天记录其实一直没有落盘。
function getStorage() {
    let gm = null;
    try {
        if (typeof window.getGM === "function") {
            gm = window.getGM();
        }
    } catch { };
    if (gm && typeof gm.getValue === "function" && typeof gm.setValue === "function") {
        return {
            get: async (key) => {
                const value = await gm.getValue(key);
                return value == null ? null : value;
            },
            set: async (key, value) => {
                await gm.setValue(key, value);
            }
        };
    }
    // 页面上下文兜底
    return {
        get: async (key) => {
            const value = localStorage.getItem(key);
            return value ? JSON.parse(value) : null;
        },
        set: async (key, value) => {
            localStorage.setItem(key, JSON.stringify(value));
        }
    };
}

// 昵称是全局唯一的（不区分房间）。写入必须走 VideoTogetherStorage + SetStorageValue，
// 且 key 需要以 Public 开头，扩展端才会放行并纳入同步表。
const NICKNAME_STORAGE_KEY = "PublicChatNickname";
const DEFAULT_NICKNAME = "匿名用户";

function getNickname() {
    const saved = getVideoTogetherStorage(NICKNAME_STORAGE_KEY, "");
    if (typeof saved === "string" && saved.trim()) {
        return saved.trim();
    }
    return DEFAULT_NICKNAME;
}

function setNickname(nickname) {
    const value = (nickname || "").trim() || DEFAULT_NICKNAME;
    try {
        if (window.VideoTogetherStorage) {
            window.VideoTogetherStorage[NICKNAME_STORAGE_KEY] = value;
        }
        sendMessageToTop(MessageType.SetStorageValue, { key: NICKNAME_STORAGE_KEY, value: value });
    } catch { }
    return value;
}

// 聊天记录存储 v2：按房间 + 分片
//   PublicChatHistory/<room>/meta    -> {v:2, chunks:n, total:m, lastActivity:ts}
//   PublicChatHistory/<room>/c0000   -> {messages:[...]}，每片最多 CHAT_CHUNK_SIZE 条
// 分片解决两件事：单条消息只重写最后一片（成本 O(200) 而不是 O(全量)），
// 单片体积也只有整份的 1/CHAT_CHUNK_SIZE，不会撞上 localStorage 单 key 上限。
// key 必须用 Public 前缀，否则 glue 的 setValue 会被权限检查拦掉（写入静默失败）。
const CHAT_HISTORY_PREFIX = "PublicChatHistory/";
const CHAT_META_SUFFIX = "/meta";
const CHAT_CHUNK_INFIX = "/c";
const CHAT_CHUNK_SIZE = 200;
// 旧版本把全部房间塞在一个 ChatHistory 里（页面上下文走 localStorage 兜底），升级时按房间读出来迁移
const LEGACY_CHAT_HISTORY_KEY = "ChatHistory";
// localStorage 只是兜底通道：单条超过这个大小就不再往里写，避免把 5MB 配额顶爆
const CHAT_LOCAL_MAX_CHARS = 1024 * 1024;
// 每个房间最多保留的条数：超出后从最旧的开始丢，只保近的
const CHAT_MAX_STORED = 5000;
// 房间 id 缺失时的兜底值（房间名由服务端下发，正常不会为空）
const DEFAULT_ROOM_ID = "default";
// 活跃分片起点涨到这个值以上就压缩一次：否则 chunks 与空 key 会一直增长
// 首个非空分片前移超过这么多片才值得搬一次；12 片要攒到约 2400 条溢出才可能触发，
// 实际等于永不执行，所以和「一次回收多少片」对齐到 8，让它在正常使用中就能跑到
const CHAT_COMPACT_MIN_FIRST = 8;
// 气泡停留时长：页面内与全屏共用，别再各写各的
const BUBBLE_VISIBLE_MS = 3000;

function chatRoomPrefix(roomId) {
    return CHAT_HISTORY_PREFIX + (roomId || DEFAULT_ROOM_ID);
}

// v1 的整份 key，只在迁移与清理时用到
function chatHistoryV1Key(roomId) {
    return chatRoomPrefix(roomId);
}

function chatMetaKey(roomId) {
    return chatRoomPrefix(roomId) + CHAT_META_SUFFIX;
}

function chatChunkKey(roomId, index) {
    return chatRoomPrefix(roomId) + CHAT_CHUNK_INFIX + String(index).padStart(4, "0");
}

function normalizeChatRecord(record) {
    if (!record || typeof record !== "object") {
        return { messages: [], lastActivity: 0 };
    }
    return {
        messages: Array.isArray(record.messages) ? record.messages : [],
        lastActivity: typeof record.lastActivity === "number" ? record.lastActivity : 0
    };
}

function normalizeChatMeta(meta) {
    if (!meta || typeof meta !== "object") {
        return { first: 0, chunks: 0, total: 0, lastActivity: 0 };
    }
    const chunks = typeof meta.chunks === "number" && meta.chunks > 0 ? Math.floor(meta.chunks) : 0;
    let first = typeof meta.first === "number" && meta.first > 0 ? Math.floor(meta.first) : 0;
    if (first > chunks) {
        first = chunks;
    }
    return {
        first: first,
        chunks: chunks,
        total: typeof meta.total === "number" && meta.total > 0 ? Math.floor(meta.total) : 0,
        lastActivity: typeof meta.lastActivity === "number" ? meta.lastActivity : 0
    };
}

function readLocalChatValue(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

function writeLocalChatValue(key, value) {
    try {
        const raw = JSON.stringify(value);
        if (raw.length > CHAT_LOCAL_MAX_CHARS) {
            return;
        }
        localStorage.setItem(key, raw);
    } catch { }
}

function readLegacyRoomRecord(roomId) {
    const blob = readLocalChatValue(LEGACY_CHAT_HISTORY_KEY);
    if (!blob || typeof blob !== "object") {
        return null;
    }
    const rooms = blob[LEGACY_CHAT_HISTORY_KEY] || blob;
    const record = rooms[roomId || DEFAULT_ROOM_ID];
    return record ? normalizeChatRecord(record) : null;
}

// 三条读取通道：本页镜像（刚写过立刻能读回）→ localStorage（不等同步）→ storage 适配器（website/油猴）
async function readRoomRecord(key) {
    const cached = getVideoTogetherStorage(key, null);
    if (cached != null) {
        return cached;
    }
    const local = readLocalChatValue(key);
    if (local != null) {
        return local;
    }
    try {
        const storage = getStorage();
        if (storage) {
            // get 的契约是「返回裸值」
            const result = await storage.get(key);
            if (result != null) {
                return result;
            }
        }
    } catch { }
    return null;
}

function writeRoomRaw(key, value) {
    try {
        if (window.VideoTogetherStorage) {
            window.VideoTogetherStorage[key] = value;
        }
    } catch { }
    writeLocalChatValue(key, value);
    sendMessageToTop(MessageType.SetStorageValue, { key: key, value: value });
}

// 真正把废弃的存储键删掉：镜像、localStorage 兜底、扩展存储三处一起清，
// 否则分片 key 只增不减。glue 侧同步维护自己的登记表，避免 30s 全量重推把它们复活。
function removeStorageKeys(keyList) {
    if (!keyList || keyList.length === 0) {
        return;
    }
    try {
        if (window.VideoTogetherStorage) {
            for (let i = 0; i < keyList.length; i++) {
                delete window.VideoTogetherStorage[keyList[i]];
            }
        }
    } catch { }
    for (let i = 0; i < keyList.length; i++) {
        try {
            localStorage.removeItem(keyList[i]);
        } catch { }
    }
    sendMessageToTop(MessageType.RemoveStorageValues, { keys: keyList });
}

async function readChatMeta(roomId) {
    const raw = await readRoomRecord(chatMetaKey(roomId));
    if (!raw || typeof raw !== "object" || raw.v !== 2) {
        return null;
    }
    return normalizeChatMeta(raw);
}

async function readChatChunk(roomId, index) {
    const raw = await readRoomRecord(chatChunkKey(roomId, index));
    return normalizeChatRecord(raw).messages;
}

async function getAllChunkMessages(roomId, meta) {
    const messages = [];
    for (let i = meta.first || 0; i < meta.chunks; i++) {
        const chunk = await readChatChunk(roomId, i);
        for (let j = 0; j < chunk.length; j++) {
            messages.push(chunk[j]);
        }
    }
    return messages;
}

// 列出某个房间当前存在的分片下标（镜像 / localStorage 两处能枚举的 key）
function listChatRoomChunkIndexes(roomId) {
    const prefix = chatRoomPrefix(roomId) + CHAT_CHUNK_INFIX;
    const indexes = new Set();
    const collect = (key) => {
        if (!key || key.indexOf(prefix) !== 0) {
            return;
        }
        const suffix = key.substring(prefix.length);
        if (!/^\d+$/.test(suffix)) {
            return;
        }
        indexes.add(parseInt(suffix, 10));
    };
    const mirror = window.VideoTogetherStorage;
    if (mirror) {
        for (const key of Object.keys(mirror)) {
            collect(key);
        }
    }
    try {
        for (let i = 0; i < localStorage.length; i++) {
            collect(localStorage.key(i));
        }
    } catch { }
    return Array.from(indexes).sort((a, b) => a - b);
}

// 只有分片、没有 meta 的房间（比如某次写入只落下了分片）：扫一遍分片把 meta 重建出来，
// 否则这些消息既列不进管理弹窗、也读不回来
async function rebuildChatMetaFromChunks(roomId) {
    const indexes = listChatRoomChunkIndexes(roomId);
    if (indexes.length === 0) {
        return null;
    }
    let total = 0;
    let lastActivity = 0;
    let first = -1;
    let last = -1;
    for (const index of indexes) {
        const chunk = await readChatChunk(roomId, index);
        if (chunk.length === 0) {
            continue;
        }
        if (first < 0) {
            first = index;
        }
        last = index;
        total += chunk.length;
        const tail = chunk[chunk.length - 1];
        if (tail && typeof tail.timestamp === "number") {
            lastActivity = Math.max(lastActivity, tail.timestamp);
        }
    }
    if (total === 0) {
        return null;
    }
    const meta = buildChatMeta(first, last + 1, total, lastActivity);
    writeRoomRaw(chatMetaKey(roomId), meta);
    return meta;
}

// meta 的唯一入口：v2 meta → 迁移旧数据 → 从分片重建，三者都没有才算空房间
async function ensureChatMeta(roomId) {
    const meta = await readChatMeta(roomId);
    if (meta) {
        return meta;
    }
    const migratable = await readMigratableMessages(roomId);
    if (migratable.length > 0) {
        return migrateMessagesToChunks(roomId, migratable);
    }
    return rebuildChatMetaFromChunks(roomId);
}

// 活跃分片起点涨太多就把存活分片搬回 0 号开始：first / chunks 不再单调增长，
// 腾空的高位分片连同本来就是空壳的槽一起删掉（走 glue 的 26 号消息），key 数才真正收敛
async function compactChatChunks(roomId, meta) {
    if (meta.first < CHAT_COMPACT_MIN_FIRST) {
        return meta;
    }
    let target = 0;
    const staleKeys = [];
    for (let i = meta.first; i < meta.chunks; i++) {
        const chunk = await readChatChunk(roomId, i);
        if (chunk.length === 0) {
            staleKeys.push(chatChunkKey(roomId, i));
            continue;
        }
        if (target !== i) {
            writeRoomRaw(chatChunkKey(roomId, target), { messages: chunk });
            staleKeys.push(chatChunkKey(roomId, i));
        }
        target += 1;
    }
    meta.first = 0;
    meta.chunks = target;
    removeStorageKeys(staleKeys);
    return meta;
}

// 迁移来源：v1 单 key（PublicChatHistory/<room>）或更早的整块 ChatHistory
async function readMigratableMessages(roomId) {
    const v1 = await readRoomRecord(chatRoomPrefix(roomId));
    if (v1) {
        const record = normalizeChatRecord(v1);
        if (record.messages.length > 0) {
            return record.messages;
        }
    }
    const legacy = readLegacyRoomRecord(roomId);
    return legacy ? legacy.messages : [];
}

// meta 的唯一构造出口：各处手写容易漏字段（first 就漏过一次）
// 写 meta 这件事只有一个入口：字段拼装散在调用点上就会漏字段（曾经漏过 first）
function writeChatMeta(roomId, meta) {
    return writeRoomRaw(chatMetaKey(roomId), meta);
}

function buildChatMeta(first, chunks, total, lastActivity) {
    return { v: 2, first: first || 0, chunks: chunks || 0, total: total || 0, lastActivity: lastActivity || 0 };
}

async function migrateMessagesToChunks(roomId, messages) {
    // 老数据可能远超上限，只迁最近的 CHAT_MAX_STORED 条
    if (messages.length > CHAT_MAX_STORED) {
        messages = messages.slice(messages.length - CHAT_MAX_STORED);
    }
    let chunks = 0;
    for (let start = 0; start < messages.length; start += CHAT_CHUNK_SIZE) {
        writeRoomRaw(chatChunkKey(roomId, chunks), { messages: messages.slice(start, start + CHAT_CHUNK_SIZE) });
        chunks += 1;
    }
    const last = messages.length > 0 ? messages[messages.length - 1] : null;
    const meta = {
        first: 0,
        chunks: chunks,
        total: messages.length,
        lastActivity: last && typeof last.timestamp === "number" ? last.timestamp : 0
    };
    writeChatMeta(roomId, buildChatMeta(meta.first, meta.chunks, meta.total, meta.lastActivity));
    // 迁移完把 v1 单 key 覆盖成空记录：glue 没有删除接口，不清掉的话下次会把它当成
    // 「还有一份更长的历史」再迁一遍，条数会翻倍
    writeRoomRaw(chatHistoryV1Key(roomId), { v: 1, messages: [], lastActivity: 0 });
    return meta;
}

async function appendChatMessageChunked(roomId, message) {
    let meta = await ensureChatMeta(roomId);
    if (!meta) {
        meta = buildChatMeta(0, 0, 0, 0);
    }
    const hasChunks = meta.chunks > meta.first;
    let index = hasChunks ? meta.chunks - 1 : meta.first;
    let chunk = hasChunks ? await readChatChunk(roomId, index) : [];
    if (chunk.length >= CHAT_CHUNK_SIZE) {
        index += 1;
        chunk = [];
    }
    chunk.push(message);
    writeRoomRaw(chatChunkKey(roomId, index), { messages: chunk });
    meta.chunks = Math.max(meta.chunks, index + 1);
    meta.total += 1;
    meta.lastActivity = typeof message.timestamp === "number" ? message.timestamp : Date.now();
    await trimRoomHistory(roomId, meta);
    await compactChatChunks(roomId, meta);
    writeChatMeta(roomId, buildChatMeta(meta.first, meta.chunks, meta.total, meta.lastActivity));
}

// 超过 CHAT_MAX_STORED 就丢最旧的：能整片丢就整片丢，否则只切掉该片的头部几条
async function trimRoomHistory(roomId, meta) {
    let excess = meta.total - CHAT_MAX_STORED;
    while (excess > 0 && meta.first < meta.chunks) {
        const chunk = await readChatChunk(roomId, meta.first);
        if (chunk.length === 0) {
            meta.first += 1;
            continue;
        }
        if (chunk.length <= excess) {
            writeRoomRaw(chatChunkKey(roomId, meta.first), { messages: [] });
            meta.first += 1;
            meta.total -= chunk.length;
            excess -= chunk.length;
            continue;
        }
        writeRoomRaw(chatChunkKey(roomId, meta.first), { messages: chunk.slice(excess) });
        meta.total -= excess;
        excess = 0;
    }
    if (meta.total < 0) {
        meta.total = 0;
    }
    // 活跃分片已经全被丢掉却还有计数，说明 meta 是脏的，以分片为准
    if (meta.first >= meta.chunks && meta.total > 0) {
        meta.total = 0;
    }
    if (meta.total === 0) {
        meta.first = 0;
        meta.chunks = 0;
    }
    return meta;
}

// 同一房间的写入串行执行：避免「读 → 改 → 写」和删除交错，把已删除的消息写回去
const chatHistoryWriteChains = new Map();

function queueRoomHistoryWrite(key, task) {
    const prev = chatHistoryWriteChains.get(key) || Promise.resolve();
    const next = prev.then(task, task);
    chatHistoryWriteChains.set(key, next.catch(() => { }));
    return next;
}

async function addMessageToHistory(roomId, sender, content, isSelf) {
    const id = roomId || DEFAULT_ROOM_ID;
    return queueRoomHistoryWrite(chatRoomPrefix(id), async () => {
        await appendChatMessageChunked(id, {
            sender: sender,
            content: content,
            timestamp: Date.now(),
            isSelf: isSelf
        });
    });
}

async function getRoomChatHistory(roomId) {
    const id = roomId || DEFAULT_ROOM_ID;
    const meta = await ensureChatMeta(id);
    if (!meta) {
        return [];
    }
    // 迁移与重建都会按上限裁剪/跳过空片，必须按最终 meta 读回来才是结果
    return getAllChunkMessages(id, meta);
}

// 删除房间历史：分片、meta、v1 单 key、旧整块 ChatHistory 一起清，
// 不留空壳（glue 没有删除接口，chrome.storage 那份用空值覆盖）
function clearRoomChatHistory(roomId) {
    const id = roomId || DEFAULT_ROOM_ID;
    return queueRoomHistoryWrite(chatRoomPrefix(id), () => clearRoomChatHistoryNow(id));
}

async function clearRoomChatHistoryNow(roomId) {
    const id = roomId || DEFAULT_ROOM_ID;
    const forget = (key) => {
        try {
            if (window.VideoTogetherStorage) {
                delete window.VideoTogetherStorage[key];
            }
        } catch { }
        try {
            localStorage.removeItem(key);
        } catch { }
    };
    const meta = await readChatMeta(id);
    const chunkFirst = meta && meta.first > 0 ? meta.first : 0;
    const chunkCount = meta && meta.chunks > 0 ? meta.chunks : 1;
    for (let i = chunkFirst; i < chunkCount; i++) {
        const key = chatChunkKey(id, i);
        forget(key);
        sendMessageToTop(MessageType.SetStorageValue, { key: key, value: { messages: [] } });
    }
    const metaKey = chatMetaKey(id);
    forget(metaKey);
    sendMessageToTop(MessageType.SetStorageValue, { key: metaKey, value: buildChatMeta(0, 0, 0, 0) });
    const v1Key = chatHistoryV1Key(id);
    forget(v1Key);
    sendMessageToTop(MessageType.SetStorageValue, { key: v1Key, value: { v: 1, messages: [], lastActivity: 0 } });
    try {
        const legacyBlob = readLocalChatValue(LEGACY_CHAT_HISTORY_KEY);
        if (legacyBlob && typeof legacyBlob === "object") {
            const rooms = legacyBlob[LEGACY_CHAT_HISTORY_KEY] || legacyBlob;
            if (rooms && Object.prototype.hasOwnProperty.call(rooms, id)) {
                delete rooms[id];
                writeLocalChatValue(LEGACY_CHAT_HISTORY_KEY, legacyBlob);
            }
        }
    } catch { }
}

// 聊天记录管理面板用：按房间汇总（分片 / v1 / 旧整块三处来源都算上）
// 收集所有出现过的房间 id（镜像 / localStorage / 旧整块 ChatHistory）
function listChatRoomIds() {
    const roomIds = new Set();
    const collect = (key) => {
        if (!key || key.indexOf(CHAT_HISTORY_PREFIX) !== 0) {
            return;
        }
        const rest = key.substring(CHAT_HISTORY_PREFIX.length);
        const slash = rest.indexOf("/");
        const roomId = slash >= 0 ? rest.substring(0, slash) : rest;
        if (roomId) {
            roomIds.add(roomId);
        }
    };
    const mirror = window.VideoTogetherStorage;
    if (mirror) {
        for (const key of Object.keys(mirror)) {
            collect(key);
        }
    }
    try {
        for (let i = 0; i < localStorage.length; i++) {
            collect(localStorage.key(i));
        }
        const legacyBlob = readLocalChatValue(LEGACY_CHAT_HISTORY_KEY);
        if (legacyBlob && typeof legacyBlob === "object") {
            const legacyRooms = legacyBlob[LEGACY_CHAT_HISTORY_KEY] || legacyBlob;
            for (const roomId of Object.keys(legacyRooms)) {
                roomIds.add(roomId);
            }
        }
    } catch { }

    return roomIds;
}

// 房间摘要：只读 meta（条数 + 最后活跃时间），不碰分片内容 —— 管理弹窗列表用这个
async function getAllRoomSummaries() {
    const summaries = {};
    for (const roomId of listChatRoomIds()) {
        const meta = await ensureChatMeta(roomId);
        if (meta) {
            if (meta.total > 0) {
                summaries[roomId] = { total: meta.total, lastActivity: meta.lastActivity || 0 };
            }
            continue;
        }
        const messages = await readMigratableMessages(roomId);
        if (!messages || messages.length === 0) {
            continue;
        }
        summaries[roomId] = {
            total: messages.length,
            lastActivity: messages[messages.length - 1].timestamp || 0
        };
    }
    return summaries;
}

    // 消息格式: {vt:昵称}消息内容
    function parseMessage(raw) {
        const match = raw.match(/^\{vt:([^}]+)\}(.*)$/);
        if (match) {
            return { sender: match[1], content: match[2] };
        }
        return { sender: "未知", content: raw };
    }

    function wrapMessage(nickname, content) {
        return `{vt:${nickname}}${content}`;
    }

    let GotTxtMsgCallback = undefined;
    let normalPanelGotTxtMsgCallback = undefined; // Store normal panel's callback for restoration

    // 聊天记录分页：两个聊天框初始只渲染最近 CHAT_INITIAL_SIZE 条，
    // 更早的消息由顶部「加载更多」（或往上滚到顶）每次再补 CHAT_PAGE_SIZE 条插入，
    // 避免长会话把成百上千个节点一次性塞进 DOM。
    const CHAT_INITIAL_SIZE = 50;
    const CHAT_PAGE_SIZE = 30;
    // 已渲染消息节点的上限（首次 50 + 一页 30）。超过后从顶部（离视口最远的一端）
    // 一次性回收到上限，并把「加载更多」重新挂回去；取首次+一页是为了不把刚点开的
    // 那一页立刻收回，DOM 也不会随会话时长无限增长。
    const CHAT_MAX_RENDERED = CHAT_INITIAL_SIZE + CHAT_PAGE_SIZE;

    // 清空一个聊天框的视图状态：消息、已渲染条数、未读、提示条、DOM 一起重置，
    // 否则续载会把已删除的消息、或者上一个房间的消息插回来
    function resetChatView(chatHistoryEl, roomId) {
        const state = getChatViewState(chatHistoryEl);
        state.messages = [];
        state.shown = 0;
        state.unread = 0;
        state.tailTrimmed = false;
        state.pinnedToBottom = true;
        if (roomId !== undefined) {
            state.roomId = roomId;
        }
        removeChatNewBadge(chatHistoryEl);
        chatHistoryEl.innerHTML = "";
        return state;
    }

    function getChatViewState(chatHistoryEl) {
        if (!chatHistoryEl.__vtChatState) {
            // pinnedToBottom：用户是不是一直贴着底部在看。默认是——视图没展开时也算，
            // 这时来的消息只该点红点，不该在展开时给他补一条「有新消息」
            chatHistoryEl.__vtChatState = { messages: [], shown: 0, unread: 0, tailTrimmed: false, pinnedToBottom: true };
        }
        return chatHistoryEl.__vtChatState;
    }

    // 全屏胶囊的悬停展开/收起延迟：太快会闪，太慢会迟钝
    const HOVER_OPEN_DELAY_MS = 120;
    const HOVER_CLOSE_DELAY_MS = 220;

    function buildChatMessageNode(msg) {
        const msgDiv = document.createElement("div");
        msgDiv.className = `chat-message ${msg.isSelf ? 'self' : 'other'}`;
        msgDiv.innerHTML = `<div class="sender">${msg.isSelf ? '我' : escapeHtml(msg.sender)}</div><div class="content">${escapeHtml(msg.content)}</div>`;
        return msgDiv;
    }

    function createChatLoadMore(chatHistoryEl, state) {
        const more = document.createElement("div");
        more.setAttribute("data-vt-chat-more", "1");
        more.className = "vt-load-more";
        more.textContent = "Load more";
        more.onclick = () => prependChatPage(chatHistoryEl, state);
        return more;
    }

    // 把上一页（更早的）消息插到「加载更多」下方，并保持视觉位置不跳动
    function prependChatPage(chatHistoryEl, state) {
        const total = state.messages.length;
        if (state.shown >= total) return;
        const from = Math.max(0, total - state.shown - CHAT_PAGE_SIZE);
        const to = total - state.shown;
        const before = chatHistoryEl.scrollHeight;
        const anchor = chatHistoryEl.querySelector("[data-vt-chat-more]");
        const frag = document.createDocumentFragment();
        for (let i = from; i < to; i++) {
            frag.appendChild(buildChatMessageNode(state.messages[i]));
        }
        if (anchor) {
            anchor.after(frag);
        } else {
            chatHistoryEl.insertBefore(frag, chatHistoryEl.firstChild);
        }
        state.shown += (to - from);
        chatHistoryEl.scrollTop += chatHistoryEl.scrollHeight - before;
        // 往上翻会让 DOM 一直变长：超出上限就从最新的那头砍掉，回到底部时再恢复
        const nodes = chatHistoryEl.querySelectorAll(".chat-message");
        const excess = nodes.length - CHAT_MAX_RENDERED;
        if (excess > 0) {
            for (let i = nodes.length - excess; i < nodes.length; i++) {
                nodes[i].remove();
            }
            state.tailTrimmed = true;
        }
        if (state.shown >= total && anchor) {
            anchor.remove();
        }
    }

    function isNearChatBottom(chatHistoryEl) {
        // 聊天框被收起（隐藏）时 clientHeight 是 0，不能当成「用户就在底部」
        if (chatHistoryEl.clientHeight === 0) {
            return false;
        }
        return chatHistoryEl.scrollHeight - chatHistoryEl.scrollTop - chatHistoryEl.clientHeight <= 40;
    }

    function removeChatNewBadge(chatHistoryEl) {
        const badge = chatHistoryEl.querySelector("[data-vt-chat-new]");
        if (badge) badge.remove();
    }

    // 用户在往上翻历史时来了新消息：不抢滚动位置，只在底部挂一条提示
    function showChatNewBadge(chatHistoryEl, unreadCount) {
        let badge = chatHistoryEl.querySelector("[data-vt-chat-new]");
        if (!badge) {
            badge = document.createElement("div");
            badge.setAttribute("data-vt-chat-new", "1");
            badge.style.cssText = "position:sticky;bottom:0;text-align:center;padding:2px 0;pointer-events:none;";
            const pill = document.createElement("span");
            pill.className = "vt-new-pill";
            pill.onclick = () => {
                chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                // 点掉提示也算看过，收起态那颗红点要一起灭
                markChatSeen(chatHistoryEl);
            };
            badge.appendChild(pill);
        }
        const pill = badge.querySelector("span");
        if (pill) {
            const count = typeof unreadCount === "number" ? unreadCount : 0;
            pill.textContent = "New messages ↓" + (count > 0 ? " " + count : "");
        }
        // 提示条必须始终是最后一个子节点，sticky 才会一直贴在底部
        chatHistoryEl.appendChild(badge);
    }

    // 超过上限时从顶部一次性回收到上限，并重新挂出「加载更多」。
    // 只在用户位于底部时回收，避免抽掉正在看的内容。
    function trimChatView(chatHistoryEl) {
        const state = getChatViewState(chatHistoryEl);
        const nodes = chatHistoryEl.querySelectorAll(".chat-message");
        const excess = nodes.length - CHAT_MAX_RENDERED;
        if (excess <= 0) return;
        if (!isNearChatBottom(chatHistoryEl)) return;
        for (let i = 0; i < excess; i++) {
            nodes[i].remove();
        }
        state.shown = Math.max(0, state.shown - excess);
        if (state.shown < state.messages.length && !chatHistoryEl.querySelector("[data-vt-chat-more]")) {
            chatHistoryEl.insertBefore(createChatLoadMore(chatHistoryEl, state), chatHistoryEl.firstChild);
        }
        chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
    }

    // 滚到底、或本来就在底部收到消息，都等于看过了：收起态那颗红点要跟着灭
    function clearPanelUnreadDot() {
        try {
            if (windowPannel && typeof windowPannel.clearChatUnread === "function") {
                windowPannel.clearChatUnread();
            }
        } catch { }
    }
    // 「已读」只有一种含义：未读清零、提示收起、收起态红点灭掉。三个调用点共用它
    function markChatSeen(chatHistoryEl) {
        if (!chatHistoryEl) return;
        getChatViewState(chatHistoryEl).unread = 0;
        getChatViewState(chatHistoryEl).pinnedToBottom = true;
        removeChatNewBadge(chatHistoryEl);
        clearPanelUnreadDot();
    }

    // 滚到顶部续载；回到底部时顺手收起「新消息」提示
    function ensureChatScrollHandler(chatHistoryEl) {
        if (chatHistoryEl.__vtScrollBound) return;
        chatHistoryEl.__vtScrollBound = true;
        const state = getChatViewState(chatHistoryEl);
        chatHistoryEl.onscroll = () => {
            // 只有「可见 + 位置往上走了」才算用户主动翻历史：
            // 程序化落底、续载补偿、恢复位置都会触发 scroll，不能被当成用户意图
            if (chatHistoryEl.clientHeight > 0) {
                const previousTop = typeof state.lastScrollTop === "number" ? state.lastScrollTop : chatHistoryEl.scrollTop;
                const movedUp = chatHistoryEl.scrollTop < previousTop - 2;
                state.lastScrollTop = chatHistoryEl.scrollTop;
                if (isNearChatBottom(chatHistoryEl)) {
                    state.pinnedToBottom = true;
                } else if (movedUp) {
                    state.pinnedToBottom = false;
                }
            }
            if (isNearChatBottom(chatHistoryEl)) {
                markChatSeen(chatHistoryEl);
                if (state.tailTrimmed) {
                    state.tailTrimmed = false;
                    renderChatHistoryPaged(chatHistoryEl, state.messages);
                    return;
                }
            }
            if (chatHistoryEl.scrollTop > 24) return;
            if (chatHistoryEl.scrollHeight <= chatHistoryEl.clientHeight + 8) return;
            prependChatPage(chatHistoryEl, state);
        };
    }

    function renderChatHistoryPaged(chatHistoryEl, messages, scrollToBottom = true) {
        if (!chatHistoryEl) return;
        const state = getChatViewState(chatHistoryEl);
        state.messages = Array.isArray(messages) ? messages.slice() : [];
        state.shown = Math.min(CHAT_INITIAL_SIZE, state.messages.length);
        const start = state.messages.length - state.shown;
        chatHistoryEl.innerHTML = "";
        const frag = document.createDocumentFragment();
        if (start > 0) {
            frag.appendChild(createChatLoadMore(chatHistoryEl, state));
        }
        for (let i = start; i < state.messages.length; i++) {
            frag.appendChild(buildChatMessageNode(state.messages[i]));
        }
        chatHistoryEl.appendChild(frag);
        if (scrollToBottom) {
            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
        } else {
            chatHistoryEl.scrollTop = 0;
        }
        ensureChatScrollHandler(chatHistoryEl);
    }

    function renderChatMessage(chatHistoryEl, sender, content, isSelf) {
        const state = getChatViewState(chatHistoryEl);
        const msg = { sender: sender, content: content, isSelf: isSelf };
        state.messages.push(msg);
        state.shown += 1;
        ensureChatScrollHandler(chatHistoryEl);
        // 追加前先判断用户是否就在底部：在底部才跟着滚，否则只提示
        const nearBottom = isNearChatBottom(chatHistoryEl);
        // 正在收起的面板不算「看得见」：那 160ms 里它只是还在缩，不该把新消息记成已读
        const visible = chatHistoryEl.offsetParent !== null && chatHistoryEl.clientHeight > 0
            && chatHistoryEl.dataset.collapsing !== '1';
        // 一直在底部（或视图本来就没展开）时不该弹提示，只有用户往回翻了才需要
        const pinnedToBottom = state.pinnedToBottom !== false || nearBottom;
        chatHistoryEl.appendChild(buildChatMessageNode(msg));
        if (isSelf) {
            markChatSeen(chatHistoryEl);
            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
        } else if (!visible) {
            // 看不见：只记账（红点靠这份计数），展开时再按 pinnedToBottom 决定落底还是挂提示
            state.unread = (state.unread || 0) + 1;
        } else if (pinnedToBottom) {
            markChatSeen(chatHistoryEl);
            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
        } else {
            state.unread = (state.unread || 0) + 1;
            showChatNewBadge(chatHistoryEl, state.unread);
        }
        trimChatView(chatHistoryEl);
    }

    function escapeHtml(text) {
        const div = document.createElement("div");
        div.textContent = text == null ? "" : text;
        // innerHTML 只转 & < >，引号会原样留下，属性值是拼进去的所以补上
        return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    class VideoTogetherFlyPannel {
        clearPageBubbles() {
            // 页面内气泡挂在 body 上，聊天面板一露出来就该收掉，别让人一边看历史一边还飘着旧气泡
            document.querySelectorAll('.chatBubble').forEach(b => {
                if (b.parentElement === document.body) {
                    b.remove();
                }
            });
        }

        scrollChatToBottom() {
            const chatHistoryEl = select("#chatHistory");
            if (!chatHistoryEl) return;
            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
        }

        markChatUnread() {
            this.chatUnreadCount = (this.chatUnreadCount || 0) + 1;
            // 红点只挂在收起态的小图标上，聊天记录按钮上不再标
            if (this.videoTogetherSamllIcon) {
                this.videoTogetherSamllIcon.classList.add('has-unread');
            }
        }

        clearChatUnread() {
            this.chatUnreadCount = 0;
            if (this.videoTogetherSamllIcon) {
                this.videoTogetherSamllIcon.classList.remove('has-unread');
            }
        }

        getPageBubbleAnchor() {
            // 气泡要浮在悬浮块头上，而不是固定贴着视口底边——面板展开时那样会压住按钮
            const candidates = [this.videoTogetherSamllIcon, this.videoTogetherFlyPannel];
            for (const el of candidates) {
                if (!el || !el.getBoundingClientRect) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    return {
                        right: Math.max(8, Math.round(window.innerWidth - rect.right)),
                        bottom: Math.max(8, Math.round(window.innerHeight - rect.top) + 8),
                    };
                }
            }
            return { right: 20, bottom: 90 };
        }

        showBubbleNotification(sender, content, container, position) {
            // 清理超过5个的旧气泡
            const existingBubbles = container.querySelectorAll(".chatBubble");
            if (existingBubbles.length >= 5) {
                existingBubbles[0].remove();
            }


            // 创建气泡
            const bubble = document.createElement("div");
            bubble.className = "chatBubble";
            let bubbleStyle;
            if (position && position.type === 'fullscreen') {
                // 全屏时挂在条形栏上方的气泡区，由 flex 从下往上叠
                bubbleStyle = `
                    position: relative;
                    background: rgba(14, 15, 22, 0.78);
                    backdrop-filter: blur(22px) saturate(115%);
                    -webkit-backdrop-filter: blur(22px) saturate(115%);
                    border: 1px solid rgba(255, 255, 255, 0.10);
                    border-radius: 14px;
                    padding: 8px 12px;
                    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
                    max-width: 100%;
                    font-size: 12.5px;
                    z-index: 2147483647;
                    color: rgba(246, 247, 252, 0.92);
                    pointer-events: auto;
                    opacity: 0;
                    transform: translateY(6px);
                    transition: opacity 0.3s ease-out, transform 0.3s ease-out;
                `;
            } else {
                bubbleStyle = `
                    position: fixed;
                    background: rgba(14, 15, 22, 0.82);
                    backdrop-filter: blur(22px) saturate(115%);
                    -webkit-backdrop-filter: blur(22px) saturate(115%);
                    border: 1px solid rgba(255, 255, 255, 0.10);
                    border-radius: 14px;
                    padding: 8px 12px;
                    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
                    max-width: 240px;
                    font-size: 12.5px;
                    z-index: 2147483000;
                    pointer-events: none;
                    color: rgba(246, 247, 252, 0.92);
                    opacity: 0;
                    transform: translateY(6px);
                    transition: opacity 0.3s ease-out, transform 0.3s ease-out, bottom 0.3s ease-out;
                `;
            }
            bubble.style.cssText = bubbleStyle;

            let pageAnchor = null;
            if (!(position && position.type === 'fullscreen')) {
                // 新气泡永远挨着悬浮块，旧的被顶上去（和全屏 flex 堆叠同向）
                pageAnchor = this.getPageBubbleAnchor();
                bubble.style.right = pageAnchor.right + 'px';
                bubble.style.bottom = pageAnchor.bottom + 'px';
            }

            bubble.innerHTML = `<span style="color: #a5b4fc; font-weight: 600;">${escapeHtml(sender)}</span>: ${escapeHtml(content)}`;

            container.appendChild(bubble);

            // 新气泡量出真实高度后再把已有的顶上去，长消息也不会叠在一起
            if (pageAnchor) {
                const shift = bubble.offsetHeight + 8;
                const maxBottom = window.innerHeight - 70;
                existingBubbles.forEach(b => {
                    if (b.parentElement !== document.body) return;
                    const cur = parseInt(b.style.bottom, 10) || 0;
                    b.style.bottom = Math.min(cur + shift, maxBottom) + 'px';
                });
            }

            // 立即显示
            requestAnimationFrame(() => {
                bubble.style.opacity = '1';
                bubble.style.transform = 'translateY(0)';
            });

            // 3秒后自动消失，悬浮时持续存在
            let hideTimer;
            const startHideTimer = () => {
                hideTimer = setTimeout(() => {
                    bubble.style.opacity = '0';
                    bubble.style.transform = 'translateY(10px)';
                    setTimeout(() => bubble.remove(), 300);
                }, BUBBLE_VISIBLE_MS);
            };
            const clearHideTimer = () => {
                clearTimeout(hideTimer);
                bubble.style.opacity = '1';
                bubble.style.transform = 'translateY(0)';
            };

            // 页面内气泡是 pointer-events:none（绝不能挡住面板点击），hover 保活对它没有意义
            if (position && position.type === 'fullscreen') {
                bubble.addEventListener('mouseenter', clearHideTimer);
                bubble.addEventListener('mouseleave', startHideTimer);
            }
            startHideTimer();
        }

        constructor() {
            this.sessionKey = "VideoTogetherFlySaveSessionKey";
            this.isInRoom = false;

            this.isMain = (window.self == window.top);
            setInterval(() => {
                if (getEnableMiniBar() && getEnableTextMessage() && document.fullscreenElement != undefined
                    && (extension.ctxRole == extension.RoleEnum.Master || extension.ctxRole == extension.RoleEnum.Member)) {
                    const qs = (s) => this.fullscreenWrapper.querySelector(s);
                    try {
                        qs("#memberCount").innerText = extension.ctxMemberCount;
                        qs("#send-button").disabled = !extension.ctxWsIsOpen;
                    } catch { };
                    if (document.fullscreenElement.contains(this.fullscreenSWrapper)) {
                        return;
                    }
                    let shadowWrapper = document.createElement("div");
                    this.fullscreenSWrapper = shadowWrapper;
                    shadowWrapper.id = "VideoTogetherfullscreenSWrapper";
                    // 宿主节点已就位，可以挂事件守卫了（键盘挂它自己，滚轮挂 window 捕获）
                    this.installPanelEventGuard();
                    let wrapper;
                    try {
                        wrapper = AttachShadow(shadowWrapper, { mode: "open" });
                        this.fullscreenWrapper = wrapper;
                    } catch (e) { console.error(e); }
                    updateInnnerHTML(wrapper, `<style>
    :host {
        all: initial;
        color-scheme: dark;
        /* 全屏悬浮条刻意压暗：半透明黑玻璃，尽量不抢画面注意力 */
        --vt-surface: rgba(17, 18, 26, 0.78);
        --vt-surface-2: rgba(255, 255, 255, 0.10);
        --vt-surface-3: rgba(255, 255, 255, 0.16);
        --vt-border: rgba(255, 255, 255, 0.14);
        --vt-border-strong: rgba(255, 255, 255, 0.26);
        --vt-fg: rgba(244, 245, 250, 0.94);
        --vt-fg-muted: rgba(244, 245, 250, 0.68);
        --vt-fg-dim: rgba(244, 245, 250, 0.44);
        --vt-accent: #4f46e5;
        --vt-accent-hover: #6366f1;
        --vt-accent-soft: rgba(129, 140, 248, 0.20);
        --vt-warn: #f97316;
        --vt-radius: 10px;
        --vt-shadow: 0 10px 30px rgba(0, 0, 0, 0.34);
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        font-size: 13px;
        line-height: 1.4;
    }

    * {
        box-sizing: border-box;
    }

    .container {
        position: absolute;
        top: 50%;
        left: 12px;
        transform: translateY(-50%);
        display: flex;
        align-items: center;
        gap: 3px;
        width: fit-content;
        padding: 2px;
        color: var(--vt-fg);
        background: var(--vt-surface);
        border: 1px solid var(--vt-border);
        border-radius: 999px;
        box-shadow: var(--vt-shadow);
        opacity: 0.9;
        transition: opacity 0.18s ease;
        backdrop-filter: blur(20px) saturate(120%);
        -webkit-backdrop-filter: blur(20px) saturate(120%);
        z-index: 2147483647;
    }

    .container:hover {
        opacity: 1;
    }

    /* 量「展开后终宽」时临时挂上：关掉过渡，让 class 切换当帧就落到终值 */
    .container.vt-measuring,
    .container.vt-measuring * {
        transition: none !important;
    }

    /* 从条形栏左缘往上堆叠：向右对齐会因宽度大于栏宽而溢出到屏幕外 */
    #bubbles-container {
        position: absolute;
        bottom: 100%;
        left: 0;
        right: auto;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
        padding-bottom: 6px;
        width: min(260px, calc(100vw - 24px));
        pointer-events: none;
    }

    /* 人数即开关：不再单独占一个箭头按钮 */
    .container .user-info {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 22px;
        padding: 0 9px;
        font-family: inherit;
        font-size: 12px;
        font-weight: 700;
        color: #312e81;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        background: rgba(255, 255, 255, 0.86);
        border: 1px solid rgba(255, 255, 255, 0.62);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
        -webkit-backdrop-filter: blur(6px);
        backdrop-filter: blur(6px);
        border-radius: 999px;
        cursor: pointer;
        transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
    }

    /* 数字是这个按钮唯一要传达的信息，单独再压一档字重与字号 */
    .container #memberCount {
        min-width: 8px;
        font-size: 12.5px;
        font-weight: 700;
        letter-spacing: 0;
        text-align: center;
        line-height: 1;
    }

    .container .user-info:hover {
        color: #1e1b4b;
        background: rgba(238, 240, 254, 0.94);
        border-color: rgba(255, 255, 255, 0.80);
    }

    /* 固定 14px 方块 + flex 居中，字形再怎么变都在正中 */
    .container .emoji {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        font-size: 12px;
        line-height: 1;
        filter: none;
        flex: none;
    }

    .container .emoji svg {
        display: block;
    }

    .container input[type='text'] {
        width: 0;
        height: 26px;
        padding: 0;
        font-family: inherit;
        font-size: 13px;
        color: var(--vt-fg);
        background: transparent;
        border: none;
        outline: none;
        margin-left: -3px;      /* 同三个按钮：收起时把 flex gap 一并抵掉 */
        transition: width 0.16s ease, padding 0.16s ease, margin-left 0.16s ease;
    }

    .container input[type='text']::placeholder {
        color: var(--vt-fg-dim);
    }

    .container input[type='text'].expand {
        width: 130px;
        padding: 0 6px;
        margin-left: 0;
    }

    .container button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 26px;
        min-width: 26px;
        padding: 0 7px;
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 600;
        color: var(--vt-fg);
        background: var(--vt-surface-2);
        border: 1px solid transparent;
        border-radius: 999px;
        cursor: pointer;
        transition: background 0.18s ease, color 0.18s ease, transform 0.12s ease;
    }

    .container button:hover {
        background: var(--vt-surface-3);
    }

    .container button:active {
        transform: scale(0.96);
    }

    .container button:focus-visible {
        outline: 2px solid #4f46e5;
        outline-offset: 2px;
    }

    /* 收起时若有未读，在人数按钮右上角点一个橙色小点 */
    .container .user-info.has-unread {
        border-color: rgba(249, 115, 22, 0.70);
    }

    .container .user-info.has-unread::after {
        content: "";
        position: absolute;
        top: -3px;
        right: -3px;
        width: 7px;
        height: 7px;
        background: var(--vt-warn);
        border-radius: 50%;
        box-shadow: 0 0 0 2px rgba(14, 15, 22, 0.92);
    }
    /* 小锁平时不占位：展开或已上锁时才滑出来，收起态胶囊保持极简 */
    .container #lock-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 0;
        min-width: 0;
        height: 20px;
        padding: 0;
        margin-left: -3px;
        color: var(--vt-fg-muted);
        background: transparent;
        opacity: 0;
        overflow: hidden;
        pointer-events: none;
        /* 收起态必须连边框一起归零：1px transparent 边框仍占 2px，胶囊右缘会留一小块底色 */
        border-width: 0;
        transition: opacity 0.16s ease, width 0.16s ease, min-width 0.16s ease,
                    margin-left 0.16s ease, border-width 0.16s ease,
                    color 0.18s ease, background 0.18s ease;
    }

    .container.expanded #lock-btn,
    .container.locked #lock-btn,
    .container #lock-btn:focus-visible {
        width: 20px;
        min-width: 20px;
        margin-left: 0;
        opacity: 1;
        pointer-events: auto;
        border-width: 1px;
    }

    .container #lock-btn:hover {
        color: var(--vt-fg);
        background: var(--vt-surface-3);
    }

    /* 上锁要一眼能看出来，否则小图标分不清开没开 */
    .container #lock-btn.locked {
        color: #fbbf24;
        background: rgba(251, 191, 36, 0.16);
    }

    .container #lock-btn svg {
        display: block;
        fill: currentColor;
    }
    .container .user-info:focus-visible {
        outline: 2px solid var(--vt-accent);
        outline-offset: 2px;
    }

    .container #close-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 0;
        min-width: 0;
        height: 20px;
        padding: 0;
        margin-left: -3px;      /* 抵掉 flex gap，收起时真正零占位 */
        font-size: 13px;
        font-weight: 500;
        line-height: 1;
        color: var(--vt-fg-muted);
        background: transparent;
        opacity: 0;
        overflow: hidden;
        pointer-events: none;
        border-width: 0;
        transition: opacity 0.16s ease, width 0.16s ease, min-width 0.16s ease,
                    margin-left 0.16s ease, border-width 0.16s ease,
                    color 0.18s ease, background 0.18s ease;
    }

    /* 和锁一起由展开态驱动：同一次状态翻转、同一条曲线，不再分两段 */
    .container.expanded #close-btn,
    .container.locked #close-btn,
    .container #close-btn:focus-visible {
        width: 20px;
        min-width: 20px;
        margin-left: 0;
        opacity: 1;
        pointer-events: auto;
        border-width: 1px;
    }

    .container #close-btn:hover {
        color: #fff;
        background: #dc2626;
    }

    .container #send-button {
        width: auto;
        min-width: 0;
        max-width: 0;
        padding: 0;
        margin-left: -3px;      /* 同 close/lock：收起时把 flex gap 一起抵掉，胶囊不多出空档 */
        white-space: nowrap;
        color: #fff;
        background: linear-gradient(180deg, var(--vt-accent-hover), var(--vt-accent));
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.30);
        opacity: 0;
        overflow: hidden;
        pointer-events: none;
        border-width: 0;
        transition: max-width 0.16s ease, min-width 0.16s ease, padding 0.16s ease,
                    margin-left 0.16s ease, border-width 0.16s ease,
                    opacity 0.16s ease, background 0.18s ease;
    }

    .container.expanded #send-button {
        min-width: 26px;
        /* 够长即可：过渡到自然宽度就停，写死小值会裁掉长语言文案 */
        max-width: 160px;
        padding: 0 7px;
        margin-left: 0;
        opacity: 1;
        pointer-events: auto;
        border-width: 1px;
    }

    .container #send-button:hover {
        background: linear-gradient(180deg, var(--vt-accent-hover), #4338ca);
    }

    .container #send-button:disabled,
    .container #send-button:disabled:hover {
        color: var(--vt-fg-dim);
        background: var(--vt-surface-2);
        box-shadow: none;
        cursor: not-allowed;
    }

    .container #chatHistory {
        display: none;
        position: absolute;
        bottom: 38px;
        /* 宽度不再由 JS 写死：左右同时吸附容器，面板宽度天然等于胶囊宽度，
           展开/收起时两者由同一次布局驱动，边缘逐帧咬合，不存在「先露一块再撑开」 */
        left: 2px;             /* 容器 border 1px + padding 2px，贴齐胶囊按钮左缘 */
        right: -1px;           /* 越过 padding + border，右缘落到胶囊外缘 */
        width: auto;
        overflow-x: hidden;
        max-height: 220px;
        padding: 10px;
        overflow-y: auto;
        overscroll-behavior: contain;
        color: var(--vt-fg);
        font-size: 12px;
        background: rgba(14, 15, 22, 0.72);
        border: 1px solid rgba(255, 255, 255, 0.10);
        border-radius: 14px;
        box-shadow: 0 12px 34px rgba(0, 0, 0, 0.40);
        backdrop-filter: blur(22px) saturate(115%);
        -webkit-backdrop-filter: blur(22px) saturate(115%);
        scrollbar-width: thin;
        scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
    }
    .container #chatHistory.show {
        display: block;
    }

    .container #chatHistory::-webkit-scrollbar {
        width: 6px;
    }

    .container #chatHistory::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.16);
        border-radius: 3px;
    }

    .container .chat-message {
        /* 排版宽度用变量而不是固定值：JS 在面板展开落定后按实际内宽算出上限写进来。
           动画期间它保持不变，所以逐帧不重排；静止时又等于面板内宽的 90%，跟面板等比例。
           直接写百分比会让每条消息在展开的 160ms 里逐帧重排，那才是「抖」的来源。 */
        width: max-content;
        max-width: var(--vt-bubble-max, 232px);
        margin-bottom: 6px;
        padding: 6px 10px;
        font-size: 12px;
        line-height: 1.45;
        border: 1px solid transparent;
        border-radius: var(--vt-radius);
        overflow-wrap: anywhere;
        word-break: break-word;
        content-visibility: auto;
        contain-intrinsic-size: auto 36px;
    }

    .container .chat-message.other {
        margin-right: auto;
        margin-left: 0;
        color: var(--vt-fg);
        background: rgba(255, 255, 255, 0.09);
        border-color: rgba(255, 255, 255, 0.07);
        border-bottom-left-radius: 4px;
    }

    .container .chat-message.self {
        margin-left: auto;
        margin-right: 0;
        color: #ffffff;
        text-align: left;
        /* 和别人的气泡保持同一层玻璃：只染主色，不做实心色块，半透明才不会在画面上砸出一块补丁 */
        background: linear-gradient(135deg, rgba(99, 102, 241, 0.34), rgba(79, 70, 229, 0.24));
        border-color: rgba(165, 180, 252, 0.24);
        border-bottom-right-radius: 4px;
    }

    .container .chat-message .sender {
        margin-bottom: 2px;
        font-size: 11px;
        font-weight: 600;
        color: var(--vt-fg-muted);
    }

    .container .chat-message.self .sender {
        color: rgba(255, 255, 255, 0.74);
        text-align: left;
    }

    .container .chat-message .content {
        margin-top: 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }

    .container .chat-message.self .content {
        text-align: left;
    }

    .container .vt-new-pill {
        display: inline-block;
        padding: 2px 10px;
        font-size: 11px;
        font-weight: 600;
        line-height: 18px;
        color: #fff;
        background: var(--vt-accent);
        border-radius: 999px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.36);
        cursor: pointer;
        pointer-events: auto;
    }

    .container .vt-new-pill:hover {
        background: var(--vt-accent-hover);
    }

    .container .vt-load-more {
        padding: 6px 0;
        font-size: 12px;
        font-weight: 500;
        color: var(--vt-fg-dim);
        text-align: center;
        cursor: pointer;
        user-select: none;
        transition: color 0.18s ease;
    }

    .container .vt-load-more:hover {
        color: var(--vt-accent-hover);
    }

    @media (prefers-reduced-motion: reduce) {
        *,
        *::before,
        *::after {
            animation-duration: 0.001ms !important;
            transition-duration: 0.001ms !important;
        }
    }
</style>
<div class="container" id="container">
    <div id="bubbles-container"></div>
    <div id="chatHistory"></div>
    <button id="toggle-chat" class="user-info" type="button" aria-expanded="false" aria-label="Show or hide chat">
        <span class="emoji" aria-hidden="true">
            <svg class="vt-icon-users" viewBox="0 0 16 16" width="13" height="13" focusable="false">
                <circle cx="11" cy="5.4" r="1.9" fill="currentColor" opacity=".5"/>
                <rect x="8.9" y="8.2" width="4.3" height="4.6" rx="2.15" fill="currentColor" opacity=".5"/>
                <circle cx="5.9" cy="5.6" r="2.3" fill="currentColor"/>
                <rect x="2.9" y="8.6" width="6" height="5" rx="2.5" fill="currentColor"/>
            </svg>
        </span>
        <span id="memberCount">0</span>
    </button>
    <button id="lock-btn" type="button" aria-pressed="false" aria-label="Auto-hide is on" title="Click to pin open">
        <svg viewBox="0 0 16 16" width="12" height="12" focusable="false" aria-hidden="true">
            <path d="M4 7.1h8a1.3 1.3 0 0 1 1.3 1.3v4.2A1.3 1.3 0 0 1 12 13.9H4a1.3 1.3 0 0 1-1.3-1.3V8.4A1.3 1.3 0 0 1 4 7.1Zm4 2.1a1.1 1.1 0 0 0-.6 2v1.1h1.2v-1.1a1.1 1.1 0 0 0-.6-2Z"/>
            <path d="M5.5 7.1V5.7a2.5 2.5 0 0 1 5 0v1.4h-1.3V5.7a1.2 1.2 0 0 0-2.4 0v1.4Z"/>
        </svg>
    </button>
    <button id="close-btn" type="button" aria-label="Close">&times;</button>
    <input type="text" placeholder="Text Message" id="text-input" aria-label="Text Message" />
    <button id="send-button" type="button">Send</button>
</div>
`);
                    document.fullscreenElement.appendChild(shadowWrapper);
                    var container = wrapper.getElementById('container');
                    let expandBtn = wrapper.getElementById('toggle-chat');
                    let msgInput = wrapper.getElementById('text-input');
                    let sendBtn = wrapper.getElementById('send-button');
                    let closeBtn = wrapper.getElementById('close-btn');
                    // 默认收起：只留人数按钮，点它才展开输入框和聊天记录
                    let expanded = false;
                    // 锁：关掉自动收起；上锁后展开态只由胶囊点击切换
                    const lockBtn = wrapper.getElementById('lock-btn');
                    // 状态与动作分开：aria-label/aria-pressed 读状态，title 说点了会发生什么
                    const LOCK_STATE_OFF = "Auto-hide is on";
                    const LOCK_STATE_ON = "Auto-hide is off";
                    const LOCK_ACTION_OFF = "Click to pin open";
                    const LOCK_ACTION_ON = "Click to resume auto-hide";
                    // 收起那一刻的滚动位置，展开时若有未读就还原到这里
                    let collapsedScrollTop = 0;
                    const chatHistoryEl = wrapper.getElementById('chatHistory');
                    // 人数文本决定胶囊宽度：算气泡排版宽度时要拿它当缓存 key
                    const memberCountEl = wrapper.getElementById('memberCount');
                    // 加载聊天历史
                    if (chatHistoryEl) {
                        const roomId = extension.roomName || DEFAULT_ROOM_ID;
                        // 与主面板共用同一份内存状态：面板已经加载过这个房间就直接复用，省一次存储读取
                        let reusedMessages = null;
                        try {
                            const panelEl = select("#chatHistory");
                            const panelState = panelEl ? getChatViewState(panelEl) : null;
                            if (panelState && panelState.roomId === roomId && panelState.messages.length > 0) {
                                reusedMessages = panelState.messages;
                                getChatViewState(chatHistoryEl).roomId = roomId;
                            }
                        } catch { }
                        const historyPromise = reusedMessages ? Promise.resolve(reusedMessages) : getRoomChatHistory(roomId);
                        historyPromise.then(messages => {
                            // 只渲染最近一页，更早的消息由顶部「加载更多」按需插入
                            if (chatHistoryEl.children.length === 0 && messages.length > 0) {
                                renderChatHistoryPaged(chatHistoryEl, messages);
                                // 历史可能比展开晚到：已经展开就补上 show，否则面板空着只剩输入框
                                if (expanded) {
                                    chatHistoryEl.classList.add('show');
                                    syncBubbleMaxWidth();
                                }
                            }
                            // 默认收起，这里只把内容定位到最新一条，展开时直接用
                            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                        }).catch(() => {});
                    }
                    // 展/收都是同一条 160ms 宽度过渡：收起后要等它缩完再摘面板，
                    // 点击判断也要等它停稳（见 isPanelAnimating）
                    const PANEL_ANIM_MS = 160;
                    let panelHideTimer = null;
                    function cancelPanelHide() {
                        if (panelHideTimer !== null) {
                            clearTimeout(panelHideTimer);
                            panelHideTimer = null;
                        }
                    }
                    // expanded 是唯一事实来源：显隐、展开态样式、aria 全部从这里同步
                    // 展/收动画期间一律不响应点击：这 160ms 里面板是半开的，用户看到的
                    // 是个中间态，此时点下去到底想开还是想关，无从判断；等它停稳再点，
                    // 语义才唯一。悬停展开和点击撞车（按下开、松开合）也就一并消失了。
                    const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
                    let panelSettleAt = 0;
                    let panelAnimToken = 0;
                    function markPanelAnimating() {
                        if (reduceMotionQuery.matches) {
                            // 过渡被压到 0.001ms，锁也必须是 0，否则就是真的吞掉点击
                            panelSettleAt = 0;
                            return;
                        }
                        // transition 从样式生效的那一帧起走，这里从当下计时会早一帧；
                        // 先给个粗值兜住，下一帧再对齐真正的起点（宁晚不早）
                        panelSettleAt = performance.now() + PANEL_ANIM_MS;
                        const token = ++panelAnimToken;
                        requestAnimationFrame(() => {
                            if (token !== panelAnimToken) return;
                            panelSettleAt = performance.now() + PANEL_ANIM_MS;
                        });
                    }
                    function isPanelAnimating() {
                        return performance.now() < panelSettleAt;
                    }
                    // 气泡排版宽度：面板内宽的 90%，按「展开后」的终宽提前算好。
                    // 提前算是关键 —— 展开动画期间这个值不动，气泡就不会逐帧重排；
                    // 而它又等于面板静止时的真实内宽比例，所以不是拍脑袋的固定值。
                    const PANEL_PADDING_PX = 20;   // #chatHistory 左右 padding 10 + 10
                    // 呼吸位顺带兜住滚动条：thin 滚动条约 8–11px，16 足够，气泡不会被裁
                    const BUBBLE_GUTTER_PX = 16;
                    let bubbleMaxCache = { key: '', value: 0 };

                    function expandedPanelInnerWidth() {
                        // key 要覆盖所有能改变胶囊宽度的渲染结果：人数文本、发送键文案、窗口宽，
                        // 以及字体是否加载完（字体换了 offsetWidth 会变、textContent 不变）
                        const key = (memberCountEl.textContent || '') + '|' + (sendBtn.textContent || '')
                            + '|' + window.innerWidth + '|' + (document.fonts ? document.fonts.status : '');
                        if (bubbleMaxCache.key === key) {
                            return bubbleMaxCache.value;
                        }
                        // 临时切到「完整展开态」量一次：只加 .expanded 不够，输入框的 .expand
                        //（宽度 0 → 130px）也要一起加上；面板本身也要临时 show ——
                        // display:none 时 clientWidth 恒为 0，而 clientWidth 才是排掉 border
                        // 与滚动条之后的真实可用宽度，不靠常量去猜滚动条占了几像素。
                        const wasExpanded = container.classList.contains('expanded');
                        const wasInputExpanded = msgInput.classList.contains('expand');
                        const wasShown = chatHistoryEl.classList.contains('show');
                        container.classList.add('vt-measuring');
                        container.classList.add('expanded');
                        msgInput.classList.add('expand');
                        chatHistoryEl.classList.add('show');
                        const inner = chatHistoryEl.clientWidth;
                        chatHistoryEl.classList.toggle('show', wasShown);
                        if (!wasExpanded) {
                            container.classList.remove('expanded');
                        }
                        if (!wasInputExpanded) {
                            msgInput.classList.remove('expand');
                        }
                        if (!wasExpanded) {
                            // 两个展开类都摘干净之后再强制一次回流：让浏览器把「最小宽度」记下来，
                            // 真正展开的 transition 才有正确起点（否则记住的是刚量到的终宽，面板瞬开）
                            void container.offsetWidth;
                        }
                        container.classList.remove('vt-measuring');
                        // clientWidth 已排除 border 与滚动条，这里只再让出面板左右 padding
                        // 和一点呼吸位；120 是超窄屏下气泡的兜底最小宽
                        const value = Math.max(120, inner - PANEL_PADDING_PX - BUBBLE_GUTTER_PX);
                        bubbleMaxCache = { key, value };
                        return value;
                    }

                    function syncBubbleMaxWidth() {
                        if (!chatHistoryEl) return;
                        chatHistoryEl.style.setProperty('--vt-bubble-max', expandedPanelInnerWidth() + 'px');
                    }
                    function applyExpandedState() {
                        // 先量终宽，再动任何展开类：此刻输入框还是收起宽度，收回后胶囊能回到最小态，
                        // 真正的展开 transition 才有正确的起点
                        if (expanded && chatHistoryEl && chatHistoryEl.children.length > 0) {
                            syncBubbleMaxWidth();
                        }
                        msgInput.classList.toggle('expand', expanded);
                        // 收起态输入框宽度为 0、发送键 max-width 为 0，仍在 Tab 序列里就会被盲打盲发
                        msgInput.tabIndex = expanded ? 0 : -1;
                        sendBtn.tabIndex = expanded ? 0 : -1;
                        container.classList.toggle('expanded', expanded);
                        if (expandBtn) {
                            expandBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
                        }
                        if (!chatHistoryEl) return;
                        if (expanded) {
                            cancelPanelHide();
                            delete chatHistoryEl.dataset.collapsing;
                            if (chatHistoryEl.children.length > 0) {
                                chatHistoryEl.classList.add('show');
                            }
                        } else {
                            collapsedScrollTop = chatHistoryEl.scrollTop;
                            // 收起时先留着让面板跟着胶囊一起缩，缩完再摘掉 —— 否则上方瞬间消失、
                            // 下方还在收，看起来又是两段。时长与胶囊的宽度过渡对齐。
                            if (chatHistoryEl.classList.contains('show')) {
                                // 标记「正在收起」：这 160ms 内面板还在，但已经不该算作可见。
                                // 只在这个分支里设：没有 timer 的分支没人负责清它
                                chatHistoryEl.dataset.collapsing = '1';
                                cancelPanelHide();
                                panelHideTimer = setTimeout(() => {
                                    panelHideTimer = null;
                                    chatHistoryEl.classList.remove('show');
                                    delete chatHistoryEl.dataset.collapsing;
                                }, PANEL_ANIM_MS);
                            }
                        }
                    }

                    function openPanel() {
                        if (!expanded) {
                            // 当前是收起状态，切换到展开
                            // 从这里往后 160ms 是展开动画，期间点击不生效
                            markPanelAnimating();
                            expanded = true;
                            applyExpandedState();
                            const viewState = chatHistoryEl ? getChatViewState(chatHistoryEl) : null;
                            const pendingUnread = viewState ? (viewState.unread || 0) : 0;
                            // 收起前贴着底部：说明用户没在翻历史，展开直接落底，不挂提示
                            const pinnedToBottom = !viewState || viewState.pinnedToBottom !== false;
                            if (viewState) {
                                viewState.unread = 0;
                            }
                            expandBtn.classList.remove('has-unread');
                            if (chatHistoryEl && chatHistoryEl.children.length > 0) {
                                if (pinnedToBottom || pendingUnread === 0) {
                                    removeChatNewBadge(chatHistoryEl);
                                    chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                                    requestAnimationFrame(() => {
                                        chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                                    });
                                } else {
                                    // 有新消息：留在上次那屏，底部挂提示，让用户自己往下翻
                                    chatHistoryEl.scrollTop = collapsedScrollTop;
                                    // 布局稳定后核一次：其实就在底部就别留提示
                                    requestAnimationFrame(() => {
                                        if (chatHistoryEl.clientHeight <= 0 || !isNearChatBottom(chatHistoryEl)) {
                                            return;
                                        }
                                        if (viewState) {
                                            viewState.unread = 0;
                                            viewState.pinnedToBottom = true;
                                        }
                                        expandBtn.classList.remove('has-unread');
                                        removeChatNewBadge(chatHistoryEl);
                                        chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                                    });
                                    requestAnimationFrame(() => {
                                        // 内容本来就没溢出，提示没有意义，直接落底
                                        if (chatHistoryEl.scrollHeight - chatHistoryEl.clientHeight <= 8) {
                                            removeChatNewBadge(chatHistoryEl);
                                            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                                            return;
                                        }
                                        showChatNewBadge(chatHistoryEl, pendingUnread);
                                    });
                                }
                            }
                            // 展开时立即隐藏所有气泡
                            const bubblesContainer = wrapper.getElementById('bubbles-container');
                            if (bubblesContainer) {
                                bubblesContainer.innerHTML = '';
                            }
                        }
                    }

                    function closePanel() {
                        if (!expanded) return;
                        // 先落展开态再交焦点：blur 会同步触发 focusout，反过来写会重入一次收起
                        expanded = false;
                        applyExpandedState();
                        // 收起动画开始，期间点击不生效
                        markPanelAnimating();
                        // 收起时输入框宽度归零，焦点必须交出去，否则后续输入会打进看不见的框里
                        const focused = wrapper.activeElement;
                        if (focused && focused.blur) {
                            focused.blur();
                        }
                    }

                    // 悬停/聚焦自动展开、移出/失焦自动收起；上锁后两者都不再触发，只能手动点收起
                    let expandedLocked = false;
                    function canAutoCollapse() {
                        // 锁住后一切的自动收起都关掉，只能手动点胶囊收
                        if (expandedLocked) return false;
                        // 指针离开条就收：输入框里还有焦点也照收（收起时 closePanel 会把焦点交回页面）。
                        // 例外是草稿没发出去——那时收掉面板，后面敲的字就全落空了
                        if (msgInput.value.trim()) return false;
                        return !container.matches(':hover');
                    }
                    function syncLockAria() {
                        lockBtn.setAttribute('aria-pressed', expandedLocked ? 'true' : 'false');
                        lockBtn.setAttribute('aria-label', expandedLocked ? LOCK_STATE_ON : LOCK_STATE_OFF);
                        lockBtn.title = expandedLocked ? LOCK_ACTION_ON : LOCK_ACTION_OFF;
                    }
                    function setLocked(next) {
                        expandedLocked = next;
                        lockBtn.classList.toggle('locked', expandedLocked);
                        // 收起态也要看得见锁，否则锁定后连解锁入口都没了
                        container.classList.toggle('locked', expandedLocked);
                        syncLockAria();
                        // 锁/关闭按钮的显隐同样走 160ms 宽度过渡，期间的点击一并屏蔽
                        markPanelAnimating();
                    }

                    // 初始就是收起态：先跑一次，让 tabIndex / aria 与 CSS 的初始外观对齐
                    applyExpandedState();
                    syncLockAria();
                    // 进出都留一小段延迟：指针从胶囊移进面板、或从面板回胶囊时不会闪一下收起
                    let hoverTimer = null;
                    function scheduleOpen() {
                        clearTimeout(hoverTimer);
                        hoverTimer = setTimeout(() => {
                            hoverTimer = null;
                            // 锁定 = 手动模式：悬停不再抢开，展开只认胶囊点击
                            if (!expandedLocked && !expanded) {
                                openPanel();
                            }
                        }, HOVER_OPEN_DELAY_MS);
                    }
                    function scheduleClose() {
                        clearTimeout(hoverTimer);
                        hoverTimer = setTimeout(() => {
                            hoverTimer = null;
                            // 延迟期间指针可能又回来了，也可能刚上锁
                            if (canAutoCollapse() && !container.matches(':hover')) {
                                closePanel();
                            }
                        }, HOVER_CLOSE_DELAY_MS);
                    }
                    function cancelScheduledToggle() {
                        clearTimeout(hoverTimer);
                        hoverTimer = null;
                    }
                    // 草稿发出去、或者被手删干净之后，指针在条外就没有理由再留着面板。
                    // mouseleave 只会触发一次，草稿清空不会重来，所以这里补一次判断
                    function scheduleCollapseIfEmpty() {
                        if (!msgInput.value.trim() && !expandedLocked && !container.matches(':hover')) {
                            scheduleClose();
                        }
                    }

                    container.addEventListener('mouseenter', scheduleOpen);
                    container.addEventListener('mouseleave', scheduleClose);
                    // 清空草稿（发出去 / 手动删空）时补判一次收起
                    msgInput.addEventListener('input', scheduleCollapseIfEmpty);
                    container.addEventListener('focusin', (e) => {
                        cancelScheduledToggle();
                        // 只有「键盘焦点」才算展开意图。鼠标按下按钮同样会触发 focusin，
                        // 若在这里展开，一路下来就是：按下展开 → 松开触发 click → 收起，
                        // 单击一次看到面板闪一下。:focus-visible 正好区分这两者。
                        const byKeyboard = e.target instanceof Element && e.target.matches(':focus-visible');
                        if (byKeyboard && !expandedLocked && !expanded) {
                            openPanel();
                        }
                    });
                    container.addEventListener('focusout', (e) => {
                        // 焦点还在条内（按钮之间切换）不算失去焦点
                        if (container.contains(e.relatedTarget)) return;
                        cancelScheduledToggle();
                        if (canAutoCollapse()) {
                            closePanel();
                        }
                    });
                    lockBtn.addEventListener('click', (e) => {
                        // 不动容器状态：只有点了才切换锁，锁住时移出鼠标不会收起
                        e.stopPropagation();
                        setLocked(!expandedLocked);
                        // 刚解锁且指针已经离开：把该收的收掉，别让它一直挂着
                        if (!expandedLocked && !container.matches(':hover')) {
                            closePanel();
                        }
                    });
                    closeBtn.onclick = () => {
                        // 整块移除：500ms 轮询下一拍会重建；display:none 会让它在整个全屏期间都回不来
                        cancelScheduledToggle();
                        cancelPanelHide();
                        this.removePanelEventGuard();
                        shadowWrapper.remove();
                        this.fullscreenSWrapper = undefined;
                        this.fullscreenWrapper = undefined;
                        if (normalPanelGotTxtMsgCallback) {
                            GotTxtMsgCallback = normalPanelGotTxtMsgCallback;
                            normalPanelGotTxtMsgCallback = undefined;
                        }
                        this.syncPanelChatAfterFullscreen();
                    }
                    // 点击胶囊即开关：上锁时是唯一方式；未上锁时主要给没有 hover 的触屏兜底
                    expandBtn.addEventListener('click', () => {
                        // 动画进行中不接招：等它完全展开或完全收起，点击语义才唯一。
                        // 这一条同时解决了「悬停展开后点一下又被收起」的冲突。
                        cancelScheduledToggle();
                        if (isPanelAnimating()) return;
                        if (expanded) {
                            closePanel();
                        } else {
                            openPanel();
                        }
                    });
                    // 悬浮条不做拖拽：拖动时页面会持续重排，卡顿明显；位置固定为左侧居中
                    sendBtn.onclick = async () => {
                        const content = msgInput.value.trim();
                        if (!content) return;
                        // Show chat UI immediately when sending
                        if (chatHistoryEl) {
                            chatHistoryEl.classList.add('show');
                            // 展开时还没有消息就不会算过气泡上限，发第一条时补一次
                            syncBubbleMaxWidth();
                        }
                        extension.currentSendingMsgId = generateUUID();
                        const nickname = getNickname();
                        const wrappedMsg = wrapMessage(nickname, content);
                        sendMessageToTop(MessageType.SendTxtMsg, { currentSendingMsgId: extension.currentSendingMsgId, value: wrappedMsg });
                    }
                    // Save current callback before fullscreen overrides it
                    normalPanelGotTxtMsgCallback = GotTxtMsgCallback;
                    GotTxtMsgCallback = async (id, msg, self) => {
                        const parsed = parseMessage(msg);
                        // 归属由 socket 那一层判定后随消息下发：本 frame 可能只是渲染方
                        const isSelf = self === true;

                        // 渲染到 UI
                        if (chatHistoryEl) {
                            renderChatMessage(chatHistoryEl, parsed.sender, parsed.content, isSelf);
                            // 显示聊天记录区域（仅当展开时）
                            if (expanded) {
                                chatHistoryEl.classList.add('show');
                                syncBubbleMaxWidth();
                            }
                        }

                        // 收起状态聊天框不可见，未读以小橙点提示在展开按钮上
                        if (!isSelf && !expanded && chatHistoryEl) {
                            const collapsedUnread = getChatViewState(chatHistoryEl).unread || 0;
                            expandBtn.classList.toggle('has-unread', collapsedUnread > 0);
                        }

                        // 气泡通知（仅接收方，全屏面板收起时显示）
                        if (!isSelf && !expanded) {
                            this.showBubbleNotification(parsed.sender, parsed.content, this.fullscreenWrapper.getElementById('bubbles-container'), { type: 'fullscreen' });
                        }

                        // TTS（发送人自己不发TTS）
                        if (!isSelf) {
                            extension.gotTextMsg(id, parsed.content, false, -1);
                        }

                        if (isSelf) {
                            msgInput.value = "";
                            scheduleCollapseIfEmpty();
                        }
                    }
                    msgInput.addEventListener("keyup", e => {
                        if (e.key == "Enter") {
                            sendBtn.click();
                        }
                    });
                } else {
                    if (this.fullscreenSWrapper != undefined) {
                        this.removePanelEventGuard();
                        this.fullscreenSWrapper.remove();
                        this.fullscreenSWrapper = undefined;
                        this.fullscreenWrapper = undefined;
                        // Restore normal panel's callback（只有确实备份过才回写，避免回写成 undefined）
                        if (normalPanelGotTxtMsgCallback) {
                            GotTxtMsgCallback = normalPanelGotTxtMsgCallback;
                            normalPanelGotTxtMsgCallback = undefined;
                        }
                        // 全屏里收到的消息没进面板那份视图，重建一次再落底
                        this.syncPanelChatAfterFullscreen();
                    }
                }
            }, 500);
            if (this.isMain) {
                document.addEventListener("click", () => {
                    this.enableSpeechSynthesis();
                });
                this.minimized = false;
                let shadowWrapper = document.createElement("div");
                shadowWrapper.id = "VideoTogetherWrapper";
                shadowWrapper.ontouchstart = (e) => { e.stopPropagation() }
                let wrapper;
                try {
                    wrapper = AttachShadow(shadowWrapper, { mode: "open" });
                    // 冒泡层先兜一刀：keydown 还有 window 捕获那层（见 installPanelKeyGuard），
                    // 这里连 keyup/keypress 一起断掉，页面挂在 document 冒泡上的快捷键也收不到。
                    // 输入框自己的 keyup（Enter 发送）在目标阶段先跑，不受影响
                    ['keydown', 'keyup', 'keypress'].forEach(t => wrapper.addEventListener(t, (e) => e.stopPropagation()));
                } catch (e) { console.error(e); }

                this.shadowWrapper = shadowWrapper;
                this.wrapper = wrapper;
                this.installPanelKeyGuard();
                updateInnnerHTML(wrapper, `<div id="peer" style="display: none;"></div>
<div id="videoTogetherFlyPannel" style="display: none;">
  <div id="videoTogetherHeader" class="vt-modal-header">
    <div class="vt-header-row">
      <span id="videoTogetherRoleText" class="vt-role-text"></span>
      <button class="nickname-btn" id="nicknameBtn" title="Click to edit nickname">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
        </svg>
        <span id="nicknameText">匿名用户</span>
      </button>
      <div class="vt-spacer"></div>
      <button id="downloadBtn" type="button" class="vt-icon-btn" style="display: none;" title="Download">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/>
        </svg>
      </button>
      <button id="easyShareCopyBtn" type="button" class="vt-icon-btn" style="display: none;" title="Copy">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/>
        </svg>
      </button>
      <a href="https://setting.2gether.video/" target="_blank" id="videoTogetherSetting" aria-label="Setting" class="vt-icon-btn" rel="noopener noreferrer">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M19.14 12.94c.04-.31.06-.63.06-.94 0-.31-.02-.63-.06-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
        </svg>
      </a>
      <a href="https://afdian.com/a/videotogether" target="_blank" id="vtDonate" class="vt-icon-btn" rel="noopener noreferrer" aria-label="Donate">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M12 4.435c-1.989-5.399-12-4.597-12 3.568 0 4.068 3.06 9.481 12 14.997 8.94-5.516 12-10.929 12-14.997 0-8.118-10-8.999-12-3.568z" />
        </svg>
      </a>
      <button id="videoTogetherMinimize" type="button" aria-label="Minimize" class="vt-icon-btn">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M18 12.998H6a1 1 0 0 1 0-2h12a1 1 0 0 1 0 2z"></path>
        </svg>
      </button>
    </div>
    <div class="vt-header-row vt-header-row-sub">
      <span id="roomNameDisplay" class="vt-room-name ellipsis" style="display: none;"></span>
      <span id="memberCount" class="vt-member-count"></span>
      <div class="vt-spacer"></div>
      <span id="videoTogetherStatusText" class="vt-status-text"></span>
    </div>
  </div>

  <div id="nicknameEditRow" class="nickname-edit-row" style="display: none;">
    <span class="nickname-edit-label">Nickname:</span>
    <input type="text" id="nicknameInput" placeholder="Enter nickname" maxlength="20" />
    <button id="saveNicknameBtn" class="vt-btn vt-btn-primary vt-btn-xs">Save</button>
    <button id="cancelNicknameEditBtn" class="vt-btn vt-btn-xs">Cancel</button>
  </div>

  <div class="vt-modal-content">

    <div class="vt-modal-body">
      <div id="mainPannel" class="content vt-main-pannel">
        <div id="roomInputContainer" class="vt-lobby-card">
          <div class="vt-lobby-head">
            <div class="vt-lobby-title">Watch together, chat live</div>
            <div class="vt-lobby-desc">Type a room name to start one, or enter a friend's room to join.</div>
          </div>
          <div class="vt-lobby-fields">
            <div class="vt-field">
              <span class="ellipsis vt-field-label" id="videoTogetherRoomNameLabel">Room</span>
              <input id="videoTogetherRoomNameInput" class="vt-input" autocomplete="off" placeholder="Name of room">
            </div>
            <div class="vt-field">
              <span class="ellipsis vt-field-label" id="videoTogetherRoomPasswordLabel" style="display: none;">Password</span>
              <input id="videoTogetherRoomPdIpt" class="vt-input" autocomplete="off" placeholder="Host's password" style="display: none;">
            </div>
          </div>
        </div>
        <div id="textMessageChat" class="vt-chat-area" style="display: none;">
          <div id="chatHistory"></div>
        </div>
        <div id="textMessageConnecting" class="vt-connecting" style="display: none;">
          <span class="vt-connecting-dot" aria-hidden="true"></span>
          <span id="textMessageConnectingStatus">Connecting to Message service...</span>
          <span id="zhcnTtsMissing"></span>
        </div>
      </div>

      <div id="voicePannel" class="content vt-voice-pannel" style="display: none;">
        <div id="videoVolumeCtrl" class="vt-slider-row">
          <span class="vt-slider-label">Video volume</span>
          <div class="range-slider">
            <input id="videoVolume" class="slider" type="range" value="100" min="0" max="100" aria-label="Video volume">
          </div>
        </div>
        <div id="callVolumeCtrl" class="vt-slider-row">
          <span class="vt-slider-label">Call Volume</span>
          <div class="range-slider">
            <input id="callVolume" class="slider" type="range" value="100" min="0" max="100" aria-label="Call Volume">
          </div>
        </div>
        <div id="iosVolumeErr" style="display: none;">
          <p class="vt-hint">iOS does not support volume adjustment</p>
        </div>
      </div>

      <div id="downloadPannel" class="vt-download-pannel" style="display: none;">
        <div class="vt-download-main">
          <span id="downloadVideoInfo" class="vt-download-info">Detecting video...</span>
          <button id="confirmDownloadBtn" class="vt-btn vt-btn-primary" style="display: none;" type="button">
            <span>Confirm and download</span>
          </button>
          <div id="downloadProgress" style="display: none;">
            <progress id="downloadProgressBar" value="0" max="100"></progress>
            <div id="speedAndStatus">
              <span id="downloadStatus"></span>
              <span id="downloadSpeed"></span>
            </div>
            <span id="downloadingAlert" class="vt-warn">Downloading, do not close page</span>
            <span id="downloadCompleted" class="vt-success" style="display: none;">Download complete</span>
          </div>
        </div>
        <div class="vt-download-links">
          <a target="_blank" rel="noopener noreferrer"
            href="https://local.2gether.video/local_videos.en-us.html">View downloaded videos</a>
          <a target="_blank" rel="noopener noreferrer"
            href="https://local.2gether.video/about.en-us.html">Copyright Notice</a>
        </div>
      </div>
    </div>

    <div id="snackbar"></div>

    <div class="vt-modal-footer">

      <div id="chatInputRow" class="vt-chat-input-row">
        <input id="textMessageInput" class="vt-input vt-chat-input" autocomplete="off" placeholder="Text Message">
        <button id="textMessageSend" class="vt-btn vt-btn-primary vt-send-btn" type="button">
          <span>Send</span>
        </button>
      </div>

      <div id="lobbyBtnGroup" class="vt-btn-row">
        <button id="videoTogetherCreateButton" class="vt-btn vt-btn-primary" type="button">
          <span>Create</span>
        </button>
        <button id="videoTogetherJoinButton" class="vt-btn vt-btn-secondary" type="button">
          <span>Join</span>
        </button>
        <button id="chatHistoryBtn" class="vt-btn" type="button">
          <span>Chat History</span>
        </button>
      </div>

      <div id="roomButtonGroup" class="vt-room-btn-group" style="display: none;">
        <div class="vt-btn-row">
          <button id="ttsBtn" class="vt-btn vt-btn-xs" type="button">
            <span>TTS</span>
          </button>
          <button id="callBtn" class="vt-btn vt-btn-success vt-btn-xs" type="button">
            <span>Call</span>
          </button>
          <button id="chatHistoryBtnRoom" class="vt-btn vt-btn-xs" type="button">
            <span>Chat History</span>
          </button>
          <button id="videoTogetherExitButton" class="vt-btn vt-btn-dangerous vt-btn-xs" type="button">
            <span>Exit</span>
          </button>
        </div>
        <div class="vt-btn-row vt-btn-row-call">
          <button id="exitCallBtn" class="vt-btn vt-btn-dangerous vt-btn-xs" type="button" style="display: none;">
            Leave call
          </button>
          <div id="callConnecting" class="lds-ellipsis" style="display: none;">
            <div></div>
            <div></div>
            <div></div>
            <div></div>
          </div>
          <button id="callErrorBtn" class="vt-icon-btn vt-icon-btn-danger" style="display: none;" type="button" aria-label="Call error">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/>
            </svg>
          </button>
          <button id="audioBtn" type="button" aria-label="Video volume" aria-pressed="false" class="vt-icon-btn" style="display: none;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
            </svg>
          </button>
          <button id="micBtn" type="button" aria-label="Microphone" aria-pressed="false" class="vt-icon-btn vt-icon-btn-active vt-modal-mic" style="display: none;">
            <svg id="micIconNoSlash" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 14c1.66 0 2.99-1.34 2.99-3L15 5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z"/>
            </svg>
            <svg id="micIconWithSlash" style="display: none;" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 14c1.66 0 2.99-1.34 2.99-3L15 5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z"/>
              <line x1="4" y1="4" x2="20" y2="20" stroke="currentColor" stroke-width="2"/>
            </svg>
          </button>
        </div>
      </div>
    </div>
  </div>
</div>
<div id="videoTogetherSamllIcon">
  <img draggable="false" id="videoTogetherMaximize"
    src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAMAAAAoLQ9TAAAABGdBTUEAALGPC/xhBQAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAACrFBMVEXg9b7e87jd87jd9Lnd9Lre9Lng9b/j98jm98vs99fy9ubu89/e1sfJqKnFnqLGoaXf9Lvd87Xe87fd8rfV67Ti9sbk98nm9sze48TX3rjU1rTKr6jFnaLe9Lfe87Xe9LjV7LPN4q3g78PJuqfQ1a7OzarIsabEnaHi9sXd8rvd8rbd87axx4u70Jrl+cvm+szQxq25lZTR1a7KvaXFo6LFnaHEnKHd6r3Y57TZ7bLb8bTZ7rKMomClun/k+MrOx6yue4PIvqfP06vLv6fFoqLEnKDT27DS3a3W6K7Y7bDT6auNq2eYn3KqlYShYXTOwLDAzZ7MyanKtqbEoaHDm6DDm5/R2K3Q2KzT4q3W6a7P3amUhWp7SEuMc2rSyri3zJe0xpPV17TKuqbGrqLEnqDQ2K3O06rP0arR2qzJx6GZX160j4rP1LOiuH2GnVzS3rXb47zQ063OzanHr6PDnaDMxajIsaXLwKfEt5y6mI/GyqSClVZzi0bDzp+8nY/d6L/X4rbQ1qzMyKjEqKHFpqLFpaLGqaO2p5KCjlZ5jky8z5izjoOaXmLc5r3Z57jU4K7S3K3NyqnBm56Mg2KTmWnM0KmwhH2IOUunfXnh8cXe8b7Z7LPV4rDBmZ3Cmp+6mZWkk32/qZihbG97P0OdinXQ3rTk+Mjf9L/d8rja6ri9lpqnh4qhgoWyk5Kmd3qmfHW3oou2vZGKpmaUrXDg9MPf9L3e876yj5Ori42Mc3aDbG6MYmyifXfHyaPU3rHH0aKDlVhkejW70Zbf9bze87be87ng9cCLcnWQd3qEbG9/ZmmBXmSflYS4u5ra5Lnd6r7U5ba2ypPB153c87re9b2Ba22EbW+AamyDb3CNgXmxsZng7sTj9sjk98rk+Mng9cHe9Lze9Lrd87n////PlyWlAAAAAWJLR0TjsQauigAAAAlwSFlzAAAOxAAADsQBlSsOGwAAAAd0SU1FB+YGGQYXBzHy0g0AAAEbSURBVBjTARAB7/4AAAECAwQFBgcICQoLDA0ODwAQEREREhMUFRYXGBkaGxwOAAYdHhEfICEWFiIjJCUmDicAKCkqKx8sLS4vMDEyMzQ1NgA3ODk6Ozw9Pj9AQUJDRDVFAEZHSElKS0xNTk9QUVJTVFUAVldYWVpbXF1eX2BhYmNkVABlZmdoaWprbG1ub3BxcnN0AEJ1dnd4eXp7fH1+f4CBgoMAc4QnhYaHiImKi4yNjo+QkQBFVFU2kpOUlZaXmJmam5ucAFRVnZ6foKGio6SlpqeoE6kAVaqrrK2ur7CxsrO0tQEDtgC3uLm6u7y9vr/AwcLDxMXGAMfIycrLzM3Oz9DR0tMdAdQA1da619jZ2tvc3d7f4OEB4iRLaea64H7qAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDIyLTA2LTI1VDA2OjIzOjAyKzAwOjAwlVQlhgAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyMi0wNi0yNVQwNjoyMzowMiswMDowMOQJnToAAAAgdEVYdHNvZnR3YXJlAGh0dHBzOi8vaW1hZ2VtYWdpY2sub3JnvM8dnQAAABh0RVh0VGh1bWI6OkRvY3VtZW50OjpQYWdlcwAxp/+7LwAAABh0RVh0VGh1bWI6OkltYWdlOjpIZWlnaHQAMTkyQF1xVQAAABd0RVh0VGh1bWI6OkltYWdlOjpXaWR0aAAxOTLTrCEIAAAAGXRFWHRUaHVtYjo6TWltZXR5cGUAaW1hZ2UvcG5nP7JWTgAAABd0RVh0VGh1bWI6Ok1UaW1lADE2NTYxMzgxODJHYkS0AAAAD3RFWHRUaHVtYjo6U2l6ZQAwQkKUoj7sAAAAVnRFWHRUaHVtYjo6VVJJAGZpbGU6Ly8vbW50bG9nL2Zhdmljb25zLzIwMjItMDYtMjUvNGU5YzJlYjRjNmRhMjIwZDgzYjcyOTYxZmI1ZTJiY2UuaWNvLnBuZ7tNVVEAAAAASUVORK5CYII=">
  </img>
</div>

<style>
  :host {
    all: initial;
    color-scheme: light;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    font-size: 14px;
    line-height: 1.5;
    /* 活力配色：靛蓝主色 + 琥珀橙点缀，浅底上保持可读 */
    --vt-bg: #ffffff;
    --vt-surface: #ffffff;
    --vt-surface-2: #f1f2fb;
    --vt-surface-3: #e7e9f8;
    --vt-border: #e0e3f3;
    --vt-border-strong: #c7cbe8;
    --vt-fg: #312e81;
    --vt-fg-muted: #5c5f92;
    --vt-fg-dim: #8b8fbd;
    --vt-accent: #4f46e5;
    --vt-accent-hover: #4338ca;
    --vt-accent-soft: #eef0fe;
    --vt-success: #059669;
    --vt-danger: #dc2626;
    --vt-warn: #ea580c;
    --vt-radius-lg: 16px;
    --vt-radius: 12px;
    --vt-radius-sm: 10px;
    --vt-shadow: 0 1px 2px rgba(49, 46, 129, 0.06), 0 12px 28px rgba(49, 46, 129, 0.12);
  }

  * {
    box-sizing: border-box;
  }

  /* 登录页内容少，面板跟着内容收高，不再留一大片空白 */
  /* 登录页没有聊天区，纵向不需要固定高度，横向多给一点，输入框才不至于被挤成一条 */
  #videoTogetherFlyPannel.vt-lobby {
    width: 360px;
    height: auto;
    min-height: 0;
  }

  #videoTogetherFlyPannel {
    display: flex;
    flex-direction: column;
    position: fixed;
    bottom: 15px;
    right: 15px;
    width: 330px;
    height: 448px;
    z-index: 2147483647;
    text-align: center;
    background: var(--vt-surface);
    border: 1px solid var(--vt-border);
    border-radius: var(--vt-radius-lg);
    box-shadow: var(--vt-shadow);
    overflow: hidden;
    color: var(--vt-fg);
    -webkit-font-smoothing: antialiased;
    backdrop-filter: blur(20px) saturate(140%);
    -webkit-backdrop-filter: blur(20px) saturate(140%);
  }

  /* ---------- 顶部 ---------- */
  #videoTogetherFlyPannel #videoTogetherHeader {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px 8px;
    background: linear-gradient(180deg, rgba(49, 46, 129, 0.03), transparent);
    border-bottom: 1px solid var(--vt-border);
    cursor: move;
    touch-action: none;
    min-height: unset;
  }

  .vt-header-row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-width: 0;
  }

  .vt-header-row-sub {
    gap: 8px;
  }

  .vt-spacer {
    flex: 1;
    min-width: 0;
  }

  .vt-role-text {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--vt-fg-muted);
    flex-shrink: 0;
  }

  .vt-room-name {
    font-size: 12px;
    font-weight: 600;
    color: var(--vt-fg);
    max-width: 120px;
    flex-shrink: 1;
  }

  .vt-member-count {
    font-size: 11px;
    color: var(--vt-fg-muted);
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }

  .vt-status-text {
    font-size: 11px;
    color: var(--vt-fg-dim);
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .nickname-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 130px;
    padding: 3px 8px;
    font-size: 12px;
    font-weight: 500;
    color: var(--vt-fg);
    background: var(--vt-surface-2);
    border: 1px solid var(--vt-border);
    border-radius: 999px;
    cursor: pointer;
    transition: background 0.18s ease, border-color 0.18s ease;
    white-space: nowrap;
  }

  .nickname-btn:hover {
    background: var(--vt-surface-3);
    border-color: var(--vt-border-strong);
  }

  .nickname-btn svg {
    flex-shrink: 0;
    color: var(--vt-fg-muted);
  }

  #nicknameText {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .vt-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    color: var(--vt-fg-muted);
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--vt-radius-sm);
    cursor: pointer;
    transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease;
    text-decoration: none;
    flex-shrink: 0;
  }

  .vt-icon-btn:hover {
    color: var(--vt-fg);
    background: var(--vt-surface-2);
    border-color: var(--vt-border);
  }

  .vt-icon-btn-danger {
    color: #dc2626;
    background: #fef2f2;
    border-color: #fecaca;
  }

  .vt-icon-btn-danger:hover {
    color: #fff;
    background: #dc2626;
  }

  .vt-icon-btn-active {
    color: #fff;
    background: var(--vt-accent);
    border-color: transparent;
  }

  .vt-icon-btn-active:hover {
    background: var(--vt-accent-hover);
  }

  /* 触发器（展开音量面板）用中性高亮，跟设备开关的 accent 实心区分开 */
  .vt-icon-btn-open {
    color: var(--vt-accent);
    background: var(--vt-accent-soft);
    border-color: var(--vt-border);
  }

  .vt-icon-btn-open:hover {
    background: var(--vt-surface-3);
  }

  /* ---------- 昵称编辑 ---------- */
  .nickname-edit-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    background: var(--vt-surface-2);
    border-bottom: 1px solid var(--vt-border);
    flex-shrink: 0;
  }

  .nickname-edit-label {
    font-size: 12px;
    color: var(--vt-fg-muted);
    flex-shrink: 0;
  }

  .nickname-edit-row input {
    flex: 1;
    min-width: 0;
    height: 28px;
    padding: 0 8px;
    font-size: 12px;
    font-family: inherit;
    color: var(--vt-fg);
    background: #ffffff;
    border: 1px solid var(--vt-border);
    border-radius: var(--vt-radius-sm);
    outline: none;
    transition: border-color 0.18s ease, box-shadow 0.18s ease;
  }

  .nickname-edit-row input:focus {
    border-color: #a5b4fc;
    box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.14);
  }

  /* ---------- 内容区 ---------- */
  .vt-modal-content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .vt-modal-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    overflow: hidden;
    padding: 10px 12px;
  }

  .vt-modal-body > #mainPannel {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 10px;
    justify-content: center;
  }

  .vt-lobby-card {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
    padding: 18px 14px;
    width: 100%;
    background: linear-gradient(180deg, #fbfbff, var(--vt-surface-2));
    border: 1px solid var(--vt-border);
    border-radius: 14px;
  }

  .vt-lobby-head {
    display: flex;
    flex-direction: column;
    gap: 5px;
    text-align: left;
  }

  .vt-lobby-title {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.01em;
    color: var(--vt-fg);
  }

  .vt-lobby-desc {
    font-size: 12px;
    line-height: 1.55;
    color: var(--vt-fg-muted);
  }

  .vt-lobby-fields {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .vt-field {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    min-width: 0;
  }

  .vt-field-label {
    width: auto;
    padding-left: 2px;
    flex-shrink: 0;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--vt-fg-muted);
    text-align: left;
  }

  .vt-input {
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    height: 40px;
    padding: 0 14px;
    font-family: inherit;
    font-size: 13.5px;
    color: var(--vt-fg);
    background: #ffffff;
    border: 1px solid var(--vt-border);
    border-radius: 10px;
    outline: none;
    transition: border-color 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
  }

  .vt-input::placeholder {
    color: var(--vt-fg-dim);
  }

  .vt-input:hover {
    border-color: var(--vt-border-strong);
  }

  .vt-input:focus {
    background: #ffffff;
    border-color: #a5b4fc;
    box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.14);
  }

  #videoTogetherRoomNameInput:disabled {
    color: var(--vt-fg-muted);
    background: transparent;
    border-color: transparent;
    padding-left: 0;
  }

  /* ---------- 聊天 ---------- */
  .vt-chat-area {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  #chatHistory {
    flex: 1;
    min-height: 0;
    max-height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 2px 2px 0;
    margin-bottom: 6px;
    width: 100%;
    text-align: left;
    scrollbar-width: thin;
    scrollbar-color: rgba(49, 46, 129, 0.18) transparent;
  }

  #chatHistory::-webkit-scrollbar {
    width: 6px;
  }

  #chatHistory::-webkit-scrollbar-thumb {
    background: rgba(49, 46, 129, 0.18);
    border-radius: 3px;
  }

  #chatHistory::-webkit-scrollbar-thumb:hover {
    background: rgba(49, 46, 129, 0.3);
  }

  .chat-message {
    padding: 7px 11px;
    border-radius: var(--vt-radius);
    margin-bottom: 6px;
    font-size: 13px;
    max-width: 85%;
    min-width: 30px;
    width: fit-content;
    word-wrap: break-word;
    overflow-wrap: anywhere;
    line-height: 1.45;
    border: 1px solid transparent;
    /* 屏幕外的消息跳过布局与绘制，长会话滚动更稳 */
    content-visibility: auto;
    contain-intrinsic-size: auto 44px;
  }

  .chat-message.self {
    margin-left: auto;
    margin-right: 0;
    text-align: left;
    color: #ffffff;
    background: linear-gradient(135deg, #4f46e5, #6366f1);
    border-color: #4f46e5;
    border-bottom-right-radius: 4px;
  }

  .chat-message.other {
    margin-right: auto;
    margin-left: 0;
    text-align: left;
    color: var(--vt-fg);
    background: #f1f2fb;
    border-color: rgba(49, 46, 129, 0.06);
    border-bottom-left-radius: 4px;
  }

  .chat-message .sender {
    font-size: 11px;
    font-weight: 600;
    margin-bottom: 2px;
    color: var(--vt-fg-muted);
  }

  .chat-message.self .sender {
    color: rgba(255, 255, 255, 0.72);
    text-align: left;
  }

  .chat-message .content {
    text-align: left;
    white-space: pre-wrap;
  }

  .chat-message.self .content {
    text-align: left;
  }

  .vt-new-pill {
    display: inline-block;
    padding: 2px 10px;
    font-size: 11px;
    font-weight: 600;
    line-height: 18px;
    color: #ffffff;
    background: #ea580c;
    border-radius: 999px;
    box-shadow: 0 4px 12px rgba(234, 88, 12, 0.30);
    cursor: pointer;
    pointer-events: auto;
    transition: background 0.18s ease;
  }

  .vt-new-pill:hover {
    background: var(--vt-accent-hover);
  }

  .vt-load-more {
    padding: 6px 0;
    font-size: 12px;
    font-weight: 500;
    color: var(--vt-fg-dim);
    text-align: center;
    cursor: pointer;
    user-select: none;
    transition: color 0.18s ease;
  }

  .vt-load-more:hover {
    color: var(--vt-accent-hover);
  }

  /* ---------- 状态 ---------- */
  .vt-connecting {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font-size: 12px;
    color: var(--vt-fg-muted);
    padding: 8px 0;
  }

  .vt-connecting-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--vt-success);
    box-shadow: 0 0 0 0 rgba(5, 150, 105, 0.5);
    animation: vt-pulse 1.6s ease-out infinite;
  }

  @keyframes vt-pulse {
    0% { box-shadow: 0 0 0 0 rgba(5, 150, 105, 0.45); }
    70% { box-shadow: 0 0 0 8px rgba(5, 150, 105, 0); }
    100% { box-shadow: 0 0 0 0 rgba(5, 150, 105, 0); }
  }

  #zhcnTtsMissing:not(:empty) {
    display: block;
    margin-top: 6px;
    font-size: 11px;
    color: #b45309;
    text-align: left;
    width: 100%;
  }

  /* ---------- 音量 ---------- */
  .vt-voice-pannel {
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: 100%;
    flex: 1;
    min-height: 0;
    justify-content: center;
  }

  .vt-slider-row {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
  }

  .vt-slider-label {
    width: 76px;
    flex-shrink: 0;
    font-size: 12px;
    color: var(--vt-fg-muted);
    text-align: left;
  }

  .range-slider {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
  }

  .slider {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background: rgba(49, 46, 129, 0.12);
    outline: none;
    padding: 0;
    margin: 0;
    cursor: pointer;
  }

  .slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--vt-fg);
    border: 3px solid var(--vt-accent);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
    transition: transform 0.15s ease;
  }

  .slider::-webkit-slider-thumb:hover {
    transform: scale(1.12);
  }

  .slider::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border: 3px solid var(--vt-accent);
    border-radius: 50%;
    background: var(--vt-fg);
    cursor: pointer;
  }

  .slider::-moz-range-track {
    height: 4px;
    border-radius: 999px;
    background: rgba(49, 46, 129, 0.12);
  }

  .slider::-moz-range-progress {
    height: 4px;
    border-radius: 999px;
    background: var(--vt-accent);
  }

  .vt-hint {
    margin: 0;
    font-size: 12px;
    color: var(--vt-fg-muted);
    text-align: left;
  }

  /* ---------- 下载 ---------- */
  .vt-download-pannel {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    justify-content: space-between;
    gap: 12px;
  }

  .vt-download-main {
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: center;
  }

  .vt-download-info {
    display: block;
    font-size: 13px;
    color: var(--vt-fg);
  }

  #downloadProgress {
    display: flex;
    flex-direction: column;
    width: 100%;
    align-items: center;
    gap: 8px;
  }

  #downloadProgressBar {
    width: 100%;
    height: 8px;
    appearance: none;
    -webkit-appearance: none;
    border: none;
    border-radius: 999px;
    overflow: hidden;
    background: rgba(49, 46, 129, 0.10);
  }

  #downloadProgressBar::-webkit-progress-bar {
    background: rgba(49, 46, 129, 0.10);
    border-radius: 999px;
  }

  #downloadProgressBar::-webkit-progress-value {
    background: linear-gradient(90deg, var(--vt-accent), var(--vt-accent-hover));
    border-radius: 999px;
  }

  #downloadProgressBar::-moz-progress-bar {
    background: var(--vt-accent);
    border-radius: 999px;
  }

  #speedAndStatus {
    display: flex;
    justify-content: space-between;
    width: 100%;
    font-size: 11px;
    color: var(--vt-fg-muted);
    font-variant-numeric: tabular-nums;
  }

  .vt-warn {
    font-size: 11px;
    color: #b45309;
  }

  .vt-success {
    font-size: 11px;
    color: #059669;
  }

  .vt-download-links {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-top: 8px;
    border-top: 1px solid var(--vt-border);
  }

  .vt-download-links a {
    display: block;
    padding: 6px 4px;
    font-size: 12px;
    color: var(--vt-fg-muted);
    text-decoration: none;
    border-radius: var(--vt-radius-sm);
    transition: color 0.18s ease, background 0.18s ease;
  }

  .vt-download-links a:hover {
    color: var(--vt-fg);
    background: var(--vt-surface-2);
  }

  /* ---------- 底部 ---------- */
  .vt-modal-footer {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px 12px;
    background: linear-gradient(0deg, rgba(49, 46, 129, 0.03), transparent);
    border-top: 1px solid var(--vt-border);
    overflow: hidden;
  }

  .vt-chat-input-row {
    display: flex;
    gap: 8px;
    width: 100%;
    align-items: center;
    flex-shrink: 0;
    min-width: 0;
  }

  .vt-chat-input-row > * {
    min-width: 0;
  }

  .vt-chat-input {
    height: 36px;
    flex: 1;
  }

  .vt-send-btn {
    height: 36px;
    min-width: 64px;
    flex-shrink: 0;
  }

  .vt-btn-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
  }

  .vt-btn-row-call {
    margin-top: 2px;
    gap: 6px;
  }

  .vt-room-btn-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  /* ---------- 按钮 ---------- */

  .vt-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 34px;
    padding: 0 14px;
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    color: var(--vt-fg);
    background: var(--vt-surface-2);
    border: 1px solid var(--vt-border);
    border-radius: 10px;
    cursor: pointer;
    outline: 0;
    user-select: none;
    touch-action: manipulation;
    transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, transform 0.12s ease, box-shadow 0.18s ease;
  }

  .vt-btn span {
    line-height: 1;
  }

  .vt-btn:hover {
    background: var(--vt-surface-3);
    border-color: var(--vt-border-strong);
  }

  .vt-btn:active {
    transform: scale(0.97);
  }

  .vt-btn:focus-visible {
    outline: 2px solid #4f46e5;
    outline-offset: 2px;
  }

  .vt-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
    transform: none;
  }

  .vt-btn-xs {
    height: 30px;
    padding: 0 10px;
    font-size: 12px;
    border-radius: 9px;
  }

  .vt-btn-primary {
    color: #ffffff;
    background: linear-gradient(180deg, #6366f1, #4f46e5);
    border-color: #4f46e5;
    box-shadow: 0 4px 12px rgba(79, 70, 229, 0.28);
  }

  .vt-btn-primary:hover {
    background: linear-gradient(180deg, #4f46e5, #4338ca);
    border-color: #4338ca;
    box-shadow: 0 6px 16px rgba(79, 70, 229, 0.34);
  }

  .vt-btn-secondary {
    color: #4338ca;
    background: #eef0fe;
    border-color: #c7d2fe;
  }

  .vt-btn-secondary:hover {
    color: #3730a3;
    background: #e0e7ff;
    border-color: #a5b4fc;
  }

  .vt-btn-success {
    color: #ffffff;
    background: rgba(5, 150, 105, 0.9);
    border-color: transparent;
  }

  .vt-btn-success:hover {
    background: var(--vt-success);
  }

  .vt-btn-dangerous {
    color: #dc2626;
    background: #fef2f2;
    border-color: #fecaca;
  }

  .vt-btn-dangerous:hover {
    color: #fff;
    background: #dc2626;
    border-color: #dc2626;
  }

  /* TTS 关闭态 */
  #ttsBtn.gray {
    color: var(--vt-fg-dim);
    background: rgba(49, 46, 129, 0.05);
    border-color: var(--vt-border);
  }

  #ttsBtn.gray:hover {
    color: var(--vt-fg-muted);
    background: var(--vt-surface-2);
  }

  #ttsBtn:not(.gray) {
    color: #4338ca;
    background: #eef0fe;
    border-color: #c7d2fe;
  }

  #ttsBtn:not(.gray):hover {
    color: #ffffff;
    background: #4f46e5;
    border-color: #4f46e5;
  }

  /* 静音态：与喇叭关闭态同一套语言——浅底、灰字、细描边 */
  #micBtn:not(.vt-icon-btn-active) {
    color: var(--vt-fg-dim);
    background: rgba(49, 46, 129, 0.05);
    border-color: var(--vt-border);
  }

  #micBtn:not(.vt-icon-btn-active):hover {
    color: var(--vt-fg-muted);
    background: var(--vt-surface-2);
  }

  /* 加载动画 */
  .lds-ellipsis {
    display: inline-block;
    position: relative;
    width: 56px;
    height: 30px;
  }

  .lds-ellipsis div {
    position: absolute;
    top: 10px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--vt-fg-muted);
    animation-timing-function: cubic-bezier(0, 1, 1, 0);
  }

  .lds-ellipsis div:nth-child(1) {
    left: 8px;
    animation: lds-ellipsis1 0.6s infinite;
  }

  .lds-ellipsis div:nth-child(2) {
    left: 8px;
    animation: lds-ellipsis2 0.6s infinite;
  }

  .lds-ellipsis div:nth-child(3) {
    left: 32px;
    animation: lds-ellipsis2 0.6s infinite;
  }

  .lds-ellipsis div:nth-child(4) {
    left: 56px;
    animation: lds-ellipsis3 0.6s infinite;
  }

  @keyframes lds-ellipsis1 {
    0% { transform: scale(0); }
    100% { transform: scale(1); }
  }

  @keyframes lds-ellipsis3 {
    0% { transform: scale(1); }
    100% { transform: scale(0); }
  }

  @keyframes lds-ellipsis2 {
    0% { transform: translate(0, 0); }
    100% { transform: translate(24px, 0); }
  }

  /* 提示条 */
  #snackbar {
    visibility: hidden;
    width: auto;
    min-width: 180px;
    max-width: 280px;
    padding: 10px 16px;
    font-size: 12px;
    color: #fff;
    text-align: center;
    background: rgba(49, 46, 129, 0.95);
    border: 1px solid var(--vt-border);
    border-radius: 10px;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);
    position: fixed;
    bottom: 72px;
    left: 50%;
    transform: translateX(-50%) translateY(100px);
    z-index: 999999;
    backdrop-filter: blur(8px);
  }

  #snackbar.show {
    visibility: visible;
    animation: slideUpFadeOut 2s ease-out forwards;
  }

  @keyframes slideUpFadeOut {
    0% { opacity: 0; transform: translateX(-50%) translateY(100px); }
    12% { opacity: 1; transform: translateX(-50%) translateY(0); }
    75% { opacity: 1; transform: translateX(-50%) translateY(0); }
    100% { opacity: 0; transform: translateX(-50%) translateY(-12px); }
  }

  /* 收起后的悬浮按钮 */
  #videoTogetherSamllIcon {
    position: fixed;
    bottom: 15px;
    right: 15px;
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 2147483647;
    background: var(--vt-surface);
    border: 1px solid var(--vt-border);
    border-radius: 14px;
    box-shadow: var(--vt-shadow);
    cursor: pointer;
    transition: transform 0.18s ease, background 0.18s ease;
    backdrop-filter: blur(16px);
  }

  #videoTogetherSamllIcon:hover {
    transform: translateY(-1px) scale(1.03);
    background: #ffffff;
  }

  /* 收起态的新消息提示：面板藏起来时聊天按钮看不见，红点只能挂在图标上 */
  #videoTogetherSamllIcon.has-unread::after {
    content: "";
    position: absolute;
    top: -1px;
    right: -1px;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--vt-warn);
    box-shadow: 0 0 0 2px var(--vt-surface);
    pointer-events: none;
  }

  #videoTogetherMaximize {
    width: 24px;
    height: 24px;
    display: block;
  }

  .ellipsis {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 键盘可达性 */
  :focus-visible {
    outline: 2px solid var(--vt-accent);
    outline-offset: 2px;
  }

  /* 尊重系统减少动态效果 */
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.001ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001ms !important;
    }
  }
</style>
`);
                (document.body || document.documentElement).appendChild(shadowWrapper);

                wrapper.querySelector("#videoTogetherMinimize").onclick = () => { this.Minimize() }
                wrapper.querySelector("#videoTogetherMaximize").onclick = () => { this.Maximize() }
                ["", "webkit"].forEach(prefix => {
                    document.addEventListener(prefix + "fullscreenchange", (event) => {
                        if (document.fullscreenElement || document.webkitFullscreenElement) {
                            hide(this.videoTogetherFlyPannel);
                            hide(this.videoTogetherSamllIcon);
                        } else {
                            if (this.minimized) {
                                this.Minimize();
                            } else {
                                this.Maximize();
                            }
                        }
                    });
                });
                wrapper.querySelector("#textMessageInput").addEventListener("keyup", e => {
                    if (e.key == "Enter") {
                        wrapper.querySelector("#textMessageSend").click();
                    }
                });
                wrapper.querySelector("#textMessageSend").onclick = async () => {
                    const input = wrapper.querySelector("#textMessageInput");
                    if (!input) return;
                    const content = input.value.trim();
                    if (!content) return;
                    extension.currentSendingMsgId = generateUUID();
                    const nickname = getNickname();
                    const wrappedMsg = wrapMessage(nickname, content);
                    WS.sendTextMessage(extension.currentSendingMsgId, wrappedMsg);
                }

                // TTS 按钮：状态一律以存储为准，存储同步时由 refreshTtsButton 刷新
                this.ttsBtn = wrapper.querySelector("#ttsBtn");
                if (this.ttsBtn) {
                    this.refreshTtsButton();
                    this.ttsBtn.addEventListener("click", (e) => {
                        e.stopPropagation();
                        const ttsEnabled = !isTtsEnabled();
                        if (window.VideoTogetherStorage) {
                            window.VideoTogetherStorage.PublicEnableTTS = ttsEnabled;
                        }
                        sendMessageToTop(MessageType.SetStorageValue, { key: "PublicEnableTTS", value: ttsEnabled });
                        this.refreshTtsButton();
                        if (ttsEnabled) {
                            // 关着的时候预热被拦住，打开时补一次，否则第一次朗读没有声音
                            this.enableSpeechSynthesis();
                        }
                    });
                }

                // 非全屏模式的 GotTxtMsgCallback
                GotTxtMsgCallback = async (id, msg, self) => {
                    const parsed = parseMessage(msg);
                    // 归属由 socket 那一层判定后随消息下发（历史的落盘也在那一层）
                    const isSelf = self === true;

                    // 渲染到 UI
                    const chatHistoryEl = select("#chatHistory");
                    if (chatHistoryEl) {
                        renderChatMessage(chatHistoryEl, parsed.sender, parsed.content, isSelf);
                    }

                    // 气泡通知（仅接收方，面板收起时显示）
                    if (!isSelf) {
                        const chatHistoryEl = select("#chatHistory");
                        if (!chatHistoryEl || chatHistoryEl.offsetParent === null) {
                            this.showBubbleNotification(parsed.sender, parsed.content, document.body, null);
                            this.markChatUnread();
                        } else {
                            // 面板可见时不该再有气泡残留
                            this.clearPageBubbles();
                        }
                    }

                    // TTS（发送人自己不发TTS）
                    if (!isSelf) {
                        extension.gotTextMsg(id, parsed.content, false, -1);
                    }

                    if (isSelf) {
                        const msgInput = select("#textMessageInput");
                        if (msgInput) msgInput.value = "";
                    }
                }

                this.lobbyBtnGroup = wrapper.querySelector("#lobbyBtnGroup");
                this.createRoomButton = wrapper.querySelector('#videoTogetherCreateButton');
                this.joinRoomButton = wrapper.querySelector("#videoTogetherJoinButton");
                this.roomButtonGroup = wrapper.querySelector('#roomButtonGroup');
                this.exitButton = wrapper.querySelector("#videoTogetherExitButton");
                this.callBtn = wrapper.querySelector("#callBtn");
                this.callBtn.onclick = () => Voice.join("", window.videoTogetherExtension.roomName);
                this.audioBtn = wrapper.querySelector("#audioBtn");
                this.micBtn = wrapper.querySelector("#micBtn");
                this.exitCallBtn = wrapper.querySelector("#exitCallBtn");
                this.videoVolume = wrapper.querySelector("#videoVolume");
                this.callVolumeSlider = wrapper.querySelector("#callVolume");
                this.callErrorBtn = wrapper.querySelector("#callErrorBtn");
                this.chatHistoryBtn = wrapper.querySelector("#chatHistoryBtn");
                this.chatHistoryBtnRoom = wrapper.querySelector("#chatHistoryBtnRoom");
                this.easyShareCopyBtn = wrapper.querySelector("#easyShareCopyBtn");
                this.textMessageChat = wrapper.querySelector("#textMessageChat");
                this.chatInputRow = wrapper.querySelector("#chatInputRow");
                this.textMessageConnecting = wrapper.querySelector("#textMessageConnecting");
                this.textMessageConnectingStatus = wrapper.querySelector("#textMessageConnectingStatus");
                this.zhcnTtsMissing = wrapper.querySelector("#zhcnTtsMissing");
                this.downloadBtn = wrapper.querySelector("#downloadBtn");
                this.initNicknameDropdown();
                hide(this.downloadBtn);
                this.confirmDownloadBtn = wrapper.querySelector("#confirmDownloadBtn")
                this.confirmDownloadBtn.onclick = () => {
                    if (extension.downloadM3u8UrlType == "video") {
                        extension.Fetch(extension.video_together_host + "/beta/counter?key=confirm_video_download")
                        debugLog(extension.downloadM3u8Url, extension.downloadM3u8UrlType)
                        sendMessageToTop(MessageType.SetStorageValue, {
                            key: "PublicNextDownload", value: {
                                filename: document.title + '.mp4',
                                url: extension.downloadM3u8Url
                            }
                        });
                        const a = document.createElement("a");
                        a.href = extension.downloadM3u8Url;
                        a.target = "_blank";
                        a.download = document.title + ".mp4";
                        a.click();
                        return;
                    }
                    extension.Fetch(extension.video_together_host + "/beta/counter?key=confirm_m3u8_download")
                    isDownloading = true;
                    const m3u8url = extension.downloadM3u8Url
                    sendMessageTo(extension.m3u8PostWindows[extension.GetM3u8WindowId(m3u8url)], MessageType.StartDownload, {
                        m3u8Url: m3u8url,
                        m3u8Content: extension.GetM3u8Content(m3u8url),
                        urls: extension.GetAllM3u8SegUrls(m3u8url),
                        title: document.title,
                        pageUrl: window.location.href
                    });

                    hide(this.confirmDownloadBtn);
                    show(select("#downloadProgress"));
                }
                this.downloadBtn.onclick = () => {
                    setInterval(() => {
                        if (isDownloading) {
                            return;
                        }
                        if (extension.downloadM3u8Url != undefined) {
                            show(this.confirmDownloadBtn);
                            select('#downloadVideoInfo').innerText = getDurationStr(extension.downloadDuration);
                        } else {
                            hide(this.confirmDownloadBtn);
                            select('#downloadVideoInfo').innerText = "Detecting video..."
                        }
                    }, 1000);
                    inDownload = true;
                    this.inputRoomName.value = "download_" + generateUUID();
                    this.createRoomButton.click()
                    hide(select('.vt-modal-footer'))
                    hide(select('#mainPannel'))
                    show(select('#downloadPannel'))
                }
                this.easyShareCopyBtn.onclick = async () => {
                    try {
                        if (isWeb()) {
                            await navigator.clipboard.writeText(extension.linkWithMemberState(window.location, extension.RoleEnum.Member, false))
                        } else {
                            let shareText = 'Click the link to watch together with me: <main_share_link>';
                            shareText = shareText.replace("<main_share_link>", await extension.generateEasyShareLink())
                            if (shareText.indexOf("<china_share_link>") != -1) {
                                shareText = shareText.replace("<china_share_link>", await extension.generateEasyShareLink(true))
                            }
                            await navigator.clipboard.writeText(shareText);
                        }
                        popupError("Copied");
                    } catch {
                        popupError("Copy failed");
                    }
                }
                this.callErrorBtn.onclick = () => {
                    Voice.join("", window.videoTogetherExtension.roomName);
                }
                this.chatHistoryBtn.onclick = async () => {
                    const summaries = await getAllRoomSummaries();
                    const roomIds = Object.keys(summaries);

                    // 创建模态框
                    const modal = document.createElement("div");
                    modal.style.cssText = `
                        position: fixed; top: 0; left: 0; right: 0; bottom: 0;
                        background: rgba(0,0,0,0.5); z-index: 2147483647;
                        display: flex; align-items: center; justify-content: center;
                    `;

                    const modalContent = document.createElement("div");
                    modalContent.style.cssText = `
                        background: #ffffff; border: 1px solid rgba(49, 46, 129, 0.10);
                        border-radius: 18px; padding: 20px;
                        max-width: 500px; max-height: 80vh; overflow-y: auto;
                        color: #312e81; font-size: 14px; width: 90%;
                        box-shadow: 0 18px 48px rgba(49, 46, 129, 0.18);
                    `;

                    modalContent.innerHTML = `
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px;">
                            <h3 style="margin: 0; color: #312e81; font-size: 15px; font-weight: 600;">Chat History Manager</h3>
                            <button id="modal-close-btn" style="
                                background: transparent; border: none; color: #565a75;
                                font-size: 24px; cursor: pointer; padding: 0 5px; line-height: 1;
                            ">×</button>
                        </div>
                        <div id="room-list"></div>
                    `;

                    modal.appendChild(modalContent);
                    document.body.appendChild(modal);

                    const roomList = modalContent.querySelector("#room-list");
                    const closeModal = () => modal.remove();
                    modalContent.querySelector("#modal-close-btn").onclick = closeModal;
                    modal.onclick = (e) => { if (e.target === modal) closeModal(); };

                    if (roomIds.length === 0) {
                        roomList.innerHTML = `<div style="text-align: center; color: #9a9cb5; padding: 30px;">No chat history</div>`;
                        return;
                    }

                    roomIds.forEach(roomId => {
                        const summary = summaries[roomId] || { total: 0, lastActivity: 0 };
                        const msgCount = summary.total;
                        const lastTime = summary.lastActivity ? new Date(summary.lastActivity).toLocaleString() : "-";

                        const roomItem = document.createElement("div");
                        roomItem.style.cssText = `
                            background: #fafbff; border-radius: 12px; padding: 12px; margin-bottom: 10px;
                            border: 1px solid rgba(49, 46, 129, 0.08);
                        `;
                        roomItem.innerHTML = `
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                                <div>
                                    <div style="font-weight: 600; color: #4338ca; word-break: break-all;">${escapeHtml(roomId)}</div>
                                    <div style="font-size: 12px; color: #565a75;">${msgCount} 条消息 | ${lastTime}</div>
                                </div>
                            </div>
                            <div class="vt-chat-preview" style="display: none; background: #fafbff; border-radius: 10px; padding: 10px; margin-bottom: 10px; max-height: 200px; overflow-y: auto; border: 1px solid rgba(49, 46, 129, 0.08); color: #3f415e;"></div>
                            <div style="display: flex; gap: 8px;">
                                <button class="preview-btn" style="
                                    flex: 1; padding: 8px; border: 1px solid transparent; border-radius: 9px;
                                    background: linear-gradient(180deg, #4338ca, #312e81); color: #fff; cursor: pointer; font-weight: 500;
                                ">Preview</button>
                                <button class="export-btn" style="
                                    flex: 1; padding: 8px; border: 1px solid transparent; border-radius: 9px;
                                    background: rgba(5, 150, 105, 0.9); color: #fff; cursor: pointer;
                                ">Export</button>
                                <button class="delete-btn" style="
                                    flex: 1; padding: 8px; border: 1px solid transparent; border-radius: 9px;
                                    background: rgba(220, 38, 38, 0.85); color: #fff; cursor: pointer;
                                ">Delete</button>
                            </div>
                        `;
                        roomList.appendChild(roomItem);

                        // 预览按钮
                        roomItem.querySelector(".preview-btn").onclick = async function() {
                            const previewEl = roomItem.querySelector(".vt-chat-preview");
                            const btn = roomItem.querySelector(".preview-btn");
                            if (previewEl.style.display === "none") {
                                previewEl.style.display = "block";
                                // 列表只带了条数：真正展开时才去读这个房间的分片
                                previewEl.textContent = "…";
                                btn.textContent = "Close";
                                btn.style.background = "rgba(49, 46, 129, 0.10)";
                                const messages = await getRoomChatHistory(roomId);
                                previewEl.innerHTML = messages.map(m =>
                                    `<div style="margin-bottom: 8px; padding-bottom: 8px; border-bottom: 1px solid rgba(49, 46, 129, 0.06);">
                                        <span style="color: ${m.isSelf ? '#4338ca' : '#34d399'};font-weight:600;">${escapeHtml(m.sender)}</span>
                                        <span style="color: #3f415e; margin-left: 8px;">${escapeHtml(m.content)}</span>
                                        <div style="font-size: 11px; color: #9a9cb5; margin-top: 4px;">${m.timestamp ? new Date(m.timestamp).toLocaleString() : ''}</div>
                                    </div>`
                                ).join('');
                                btn.textContent = "Close";
                                btn.style.background = "rgba(49, 46, 129, 0.10)";
                            } else {
                                previewEl.style.display = "none";
                                btn.textContent = "Preview";
                                btn.style.background = "linear-gradient(180deg, #4338ca, #312e81)";
                            }
                        };

                        // 导出按钮
                        roomItem.querySelector(".export-btn").onclick = async function() {
                            const messages = await getRoomChatHistory(roomId);
                            const text = messages.map(m =>
                                `[${m.timestamp ? new Date(m.timestamp).toLocaleString() : ''}] ${m.sender}: ${m.content}`
                            ).join('\n');
                            const blob = new Blob([text], { type: 'text/plain' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `chat_history_${roomId}_${Date.now()}.txt`;
                            a.click();
                            // 延迟释放：Firefox 里紧跟 click 立刻 revoke 可能抢在下载启动之前
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                            popupError("Download started");
                        };

                        // 删除按钮
                        roomItem.querySelector(".delete-btn").onclick = function() {
                            if (confirm("Are you sure you want to delete this room's chat history?")) {
                                const currentRoomId = extension.roomName || DEFAULT_ROOM_ID;
                                const isCurrentRoom = roomId === currentRoomId;
                                delete summaries[roomId];
                                clearRoomChatHistory(roomId);
                                roomItem.remove();
                                if (roomList.children.length === 0) {
                                    roomList.innerHTML = `<div style="text-align: center; color: #9a9cb5; padding: 30px;">No chat history</div>`;
                                }
                                // Clear chat UI if deleting current room's history
                                if (isCurrentRoom) {
                                    const chatHistoryEl = select("#chatHistory");
                                    if (chatHistoryEl) {
                                        // 视图状态一起清掉，否则往下拉「加载更多」会把已删除的消息插回来
                                        resetChatView(chatHistoryEl);
                                        chatHistoryEl.classList.remove('show');
                                    }
                                    // 全屏小窗里的同名状态同样要清，否则那边续载会把消息插回来
                                    try {
                                        const fsWrapper = window.videoTogetherFlyPannel && window.videoTogetherFlyPannel.fullscreenWrapper;
                                        const fsChat = fsWrapper ? fsWrapper.getElementById('chatHistory') : null;
                                        if (fsChat) {
                                            resetChatView(fsChat);
                                            fsChat.classList.remove('show');
                                        }
                                    } catch { }
                                }
                            }
                        };
                    });
                }
                this.chatHistoryBtnRoom.onclick = this.chatHistoryBtn.onclick;
                this.videoVolume.oninput = () => {
                    extension.videoVolume = this.videoVolume.value;
                    sendMessageToTop(MessageType.ChangeVideoVolume, { volume: extension.getVideoVolume() / 100 });
                }
                this.callVolumeSlider.oninput = () => {
                    extension.voiceVolume = this.callVolumeSlider.value;
                    [...select('#peer').querySelectorAll("*")].forEach(e => {
                        e.volume = extension.getVoiceVolume() / 100;
                    });
                }
                initRangeSlider(this.videoVolume);
                initRangeSlider(this.callVolumeSlider);
                this.audioBtn.onclick = async () => {
                    let hideMain = select('#mainPannel').style.display == 'none';

                    dsply(select('#mainPannel'), hideMain);
                    dsply(select('#voicePannel'), !hideMain);
                    // 这是个折叠面板的触发器，不是设备开关：用 open 态而不是 active 态，
                    // 免得和麦克风的「开/关」读成同一件事
                    this.audioBtn.classList.toggle('vt-icon-btn-open', hideMain);
                    this.audioBtn.setAttribute("aria-expanded", hideMain ? "true" : "false");
                    if (await isAudioVolumeRO()) {
                        show(select('#iosVolumeErr'));
                        hide(select('#videoVolumeCtrl'));
                        hide(select('#callVolumeCtrl'));
                    }
                }
                this.micBtn.onclick = async () => {
                    switch (Voice.status) {
                        case VoiceStatus.STOP: {
                            // TODO need fix
                            await Voice.join();
                            break;
                        }
                        case VoiceStatus.UNMUTED: {
                            Voice.mute();
                            break;
                        }
                        case VoiceStatus.MUTED: {
                            Voice.unmute();
                            break;
                        }
                    }
                }
                this.exitCallBtn.onclick = () => {
                    Voice.stop();
                }

                this.createRoomButton.onclick = this.CreateRoomButtonOnClick.bind(this);
                this.joinRoomButton.onclick = this.JoinRoomButtonOnClick.bind(this);
                this.exitButton.onclick = (() => {
                    window.videoTogetherExtension.exitRoom();
                });
                this.videoTogetherRoleText = wrapper.querySelector("#videoTogetherRoleText")
                this.videoTogetherSetting = wrapper.querySelector("#videoTogetherSetting");
                this.roomNameDisplay = wrapper.querySelector("#roomNameDisplay");
                this.roomInputContainer = wrapper.querySelector("#roomInputContainer");
                hide(this.videoTogetherSetting);
                this.inputRoomName = wrapper.querySelector('#videoTogetherRoomNameInput');
                this.inputRoomPassword = wrapper.querySelector("#videoTogetherRoomPdIpt");
                this.inputRoomNameLabel = wrapper.querySelector('#videoTogetherRoomNameLabel');
                this.inputRoomPasswordLabel = wrapper.querySelector("#videoTogetherRoomPasswordLabel");
                this.videoTogetherHeader = wrapper.querySelector("#videoTogetherHeader");
                this.videoTogetherFlyPannel = wrapper.getElementById("videoTogetherFlyPannel");
                this.videoTogetherSamllIcon = wrapper.getElementById("videoTogetherSamllIcon");
                // 收起后的小图标也能拖，位置与主面板互不影响（保留 hover 的 transform 效果）
                attachFloatingDrag(this.videoTogetherSamllIcon, this.videoTogetherSamllIcon, { removeTransform: false });

                this.volume = 1;
                this.statusText = wrapper.querySelector("#videoTogetherStatusText");
                this.InLobby(true);
                this.Init();
                setInterval(() => {
                    this.ShowPannel();
                }, 1000);
            }

            try {
                const loadingEl = document.querySelector("#videoTogetherLoading");
                if (loadingEl) loadingEl.remove();
            } catch { }
        }

        ShowTxtMsgTouchPannel() {
            try {
                function exitFullScreen() {
                    if (document.exitFullscreen) {
                        document.exitFullscreen();
                    } else if (document.webkitExitFullscreen) { /* Safari */
                        document.webkitExitFullscreen();
                    } else if (document.mozCancelFullScreen) { /* Firefox */
                        document.mozCancelFullScreen();
                    }
                }
                exitFullScreen();
            } catch { }
            try {
                this.txtMsgTouchPannel.remove();
            } catch { }
            this.txtMsgTouchPannel = document.createElement('div');
            let touch = this.txtMsgTouchPannel;
            touch.id = "videoTogetherTxtMsgTouch";
            touch.style.width = "100%";
            touch.style.height = "100%";
            touch.style.position = "fixed";
            touch.style.top = "0";
            touch.style.left = "0";
            touch.style.zIndex = "2147483647";
            touch.style.background = "rgba(250, 250, 250, 0.96)";
            touch.style.display = "flex";
            touch.style.justifyContent = "center";
            touch.style.alignItems = "center";
            touch.style.padding = "0px";
            touch.style.flexDirection = "column";
            touch.style.lineHeight = "40px";
            AttachShadow(this.txtMsgTouchPannel, { mode: "open" })
            touch.addEventListener('click', function () {
                windowPannel.enableSpeechSynthesis();
                document.body.removeChild(touch);
                windowPannel.txtMsgTouchPannel = undefined;
            });
            document.body.appendChild(touch);

            this.setTxtMsgTouchPannelText("VideoTogether: You got a new message, click the screen to receive");
        }

        setTxtMsgInterface(type) {
            // ScheduledTask 每 2 秒就会带着当前状态再调一次：重复调用只保证可见性，
            // 不再重跑清气泡、清红点、重载历史这些有副作用的活
            if (this.txtMsgInterfaceType === type) return;
            this.txtMsgInterfaceType = type;
            hide(this.textMessageChat);
            hide(this.chatInputRow);
            hide(this.textMessageConnecting);
            hide(this.textMessageConnectingStatus);
            hide(this.zhcnTtsMissing);
            if (type == 0) {

            }
            if (type == 1) {
                show(this.textMessageChat);
                // show() 会把 display 清成空串，这里必须显式还原 flex，否则 gap 失效、排布退化
                this.chatInputRow.style.display = "flex";
                // 加载聊天历史；顺带收掉聊天面板露出前留下的气泡与红点
                this.clearPageBubbles();
                // 面板没收起、只是聊天视图关着时不会走 markChatUnread，这里跟视图内的计数取大
                const openChatEl = select("#chatHistory");
                const openView = openChatEl ? getChatViewState(openChatEl) : null;
                const viewUnread = openView ? (openView.unread || 0) : 0;
                // 用户上次贴着底部就说明他没在翻历史：来消息只给红点，打开也不留提示
                const pinnedToBottom = !openView || openView.pinnedToBottom !== false;
                const pendingUnread = Math.max(this.chatUnreadCount || 0, viewUnread);
                const prevScrollTop = openChatEl ? openChatEl.scrollTop : 0;
                this.clearChatUnread();
                if (pinnedToBottom) {
                    if (openView) {
                        openView.unread = 0;
                    }
                    if (openChatEl) {
                        removeChatNewBadge(openChatEl);
                    }
                    // 一直贴底：直接落到底部，不需要用户手动滚
                    this.loadChatHistory(0, prevScrollTop);
                    requestAnimationFrame(() => this.scrollChatToBottom());
                } else {
                    // 翻过历史：保留原位置，底部挂提示
                    this.loadChatHistory(pendingUnread, prevScrollTop);
                    // 布局稳定后再核一次：人其实就在底部（标志被程序化滚动带偏过）就不该留提示
                    if (openChatEl) {
                        requestAnimationFrame(() => {
                            if (openChatEl.clientHeight <= 0 || !isNearChatBottom(openChatEl)) {
                                return;
                            }
                            if (openView) {
                                openView.unread = 0;
                                openView.pinnedToBottom = true;
                            }
                            removeChatNewBadge(openChatEl);
                            this.clearChatUnread();
                            openChatEl.scrollTop = openChatEl.scrollHeight;
                        });
                    }
                }
            }
            if (type == 2) {
                show(this.textMessageConnecting);
                this.textMessageConnectingStatus.innerText = "Connecting to Message service..."
                show(this.textMessageConnectingStatus);
            }
            if (type == 3) {
                show(this.textMessageConnecting);
                show(this.zhcnTtsMissing);
            }
            if (type == 4) {
                show(this.textMessageConnecting);
                this.textMessageConnectingStatus.innerText = "Text Message is disabled"
                show(this.textMessageConnectingStatus);
            }
        }

        // 面板内的按键不外泄：页面播放器的快捷键（方向键快进/快退、空格暂停）大多挂在
        // document/window 的捕获阶段，宿主冒泡阶段拦不到，光标一挪就把播放进度带跑了。
        // 这里在 window 捕获先截住，只断传播、不 preventDefault —— 字符输入和光标移动
        // 都是默认行为，不受影响；keyup 也不拦，输入框自己的 Enter 发送照旧。
        installPanelKeyGuard() {
            if (this.panelKeyGuard) {
                return;
            }
            const blockPanelKeys = (e) => {
                const panel = this.shadowWrapper;
                if (panel && e.composedPath().includes(panel)) {
                    e.stopPropagation();
                }
            };
            window.addEventListener('keydown', blockPanelKeys, { capture: true });
            window.addEventListener('keypress', blockPanelKeys, { capture: true });
            this.panelKeyGuard = blockPanelKeys;
        }

        // 全屏聊天条存在期间，条内的鼠标/键盘事件不再外泄给网页播放器。
        // keydown 必须再挂一层 window 捕获：播放器的快捷键多半在 document/window 的捕获阶段，
        // 宿主冒泡阶段拦不到（按空格既打字又暂停就是这么漏出去的）。捕获层只断传播、不动默认
        // 行为，字符照常输入；keyup 仍留在宿主冒泡，Enter 发送才不会被一起拦死。
        // 滚轮挂在 window 捕获：条内没有 wheel 监听，直接截断最省事，也不影响聊天记录的原生滚动。
        installPanelEventGuard() {
            const host = this.fullscreenSWrapper;
            if (!host) {
                return;
            }
            // 面板重建过时旧守卫还挂在已经摘掉的宿主上：先拆再挂，否则新条一个键都拦不住
            if (this.panelEventGuard) {
                if (this.panelEventGuard.host === host) {
                    return;
                }
                this.removePanelEventGuard();
            }
            const blockKeys = (e) => e.stopPropagation();
            const blockKeyCapture = (e) => {
                if (this.fullscreenSWrapper && e.composedPath().includes(this.fullscreenSWrapper)) {
                    e.stopPropagation();
                }
            };
            host.addEventListener('keydown', blockKeys);
            host.addEventListener('keyup', blockKeys);
            host.addEventListener('keypress', blockKeys);
            window.addEventListener('keydown', blockKeyCapture, { capture: true });
            const blockWheel = (e) => {
                if (this.fullscreenSWrapper && e.composedPath().includes(this.fullscreenSWrapper)) {
                    e.stopPropagation();
                }
            };
            window.addEventListener('wheel', blockWheel, { capture: true, passive: true });
            this.panelEventGuard = { host, blockKeys, blockKeyCapture, blockWheel };
        }

        removePanelEventGuard() {
            const guard = this.panelEventGuard;
            if (!guard) {
                return;
            }
            guard.host.removeEventListener('keydown', guard.blockKeys);
            guard.host.removeEventListener('keyup', guard.blockKeys);
            guard.host.removeEventListener('keypress', guard.blockKeys);
            window.removeEventListener('keydown', guard.blockKeyCapture, { capture: true });
            window.removeEventListener('wheel', guard.blockWheel, { capture: true });
            this.panelEventGuard = null;
        }

        // 全屏期间收发的消息只进了全屏那份视图，面板还停在进入全屏前的旧列表：
        // 退出来必须从存储重载一次，否则「全屏里收到的消息，退出全屏看不到」
        syncPanelChatAfterFullscreen() {
            const panelEl = select("#chatHistory");
            if (!panelEl) return;
            const wasChatOpen = this.txtMsgInterfaceType === 1;
            // 守卫是按 type 比的：主动作废，下一次 setTxtMsgInterface 才会重跑副作用
            this.txtMsgInterfaceType = null;
            resetChatView(panelEl, extension.roomName || DEFAULT_ROOM_ID);
            if (wasChatOpen) {
                this.setTxtMsgInterface(1);
            } else {
                this.loadChatHistory(0);
            }
        }

        loadChatHistory(pendingUnread = 0, prevScrollTop = 0) {
            const chatHistoryEl = select("#chatHistory");
            if (!chatHistoryEl) return;
            const roomId = extension.roomName || DEFAULT_ROOM_ID;
            const state = getChatViewState(chatHistoryEl);
            // 换房间时 DOM 里还是上一个房间的消息：状态不清掉的话，
            // 「已有消息更完整」的判断会跳过新房历史，新消息继续追加进旧列表
            if (state.roomId !== roomId) {
                resetChatView(chatHistoryEl, roomId);
            }
            getRoomChatHistory(roomId).then(messages => {
                const showPendingBadge = () => {
                    if (pendingUnread <= 0) return;
                    requestAnimationFrame(() => {
                        // 内容没超过一屏时没有「下面还有」这回事，不挂提示，直接落到底
                        if (chatHistoryEl.scrollHeight - chatHistoryEl.clientHeight <= 8) {
                            state.unread = 0;
                            removeChatNewBadge(chatHistoryEl);
                            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                            return;
                        }
                        state.unread = pendingUnread;
                        showChatNewBadge(chatHistoryEl, pendingUnread);
                    });
                };
                if (!messages || messages.length === 0) {
                    showPendingBadge();
                    return;
                }
                // 已经有实时消息时，只有历史更完整才重绘，避免重复渲染
                if (state.messages.length >= messages.length) {
                    showPendingBadge();
                    return;
                }
                if (pendingUnread > 0) {
                    // 有新消息：停在用户上次看的位置，底部常驻一条“新消息”
                    renderChatHistoryPaged(chatHistoryEl, messages, false);
                    if (prevScrollTop > 0) chatHistoryEl.scrollTop = prevScrollTop;
                    requestAnimationFrame(() => {
                        if (chatHistoryEl.scrollHeight - chatHistoryEl.clientHeight <= 8) {
                            // 一屏都装得下，用户已经看完了：清掉计数与残留提示
                            state.unread = 0;
                            removeChatNewBadge(chatHistoryEl);
                            chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                            return;
                        }
                        state.unread = pendingUnread;
                        showChatNewBadge(chatHistoryEl, pendingUnread);
                    });
                } else {
                    renderChatHistoryPaged(chatHistoryEl, messages, true);
                    requestAnimationFrame(() => this.scrollChatToBottom());
                }
            }).catch(() => {});
        }

        initNicknameDropdown() {
            if (!this.wrapper) return;

            const nicknameBtn = this.wrapper.querySelector("#nicknameBtn");
            const nicknameText = this.wrapper.querySelector("#nicknameText");
            const nicknameEditRow = this.wrapper.querySelector("#nicknameEditRow");
            const nicknameInput = this.wrapper.querySelector("#nicknameInput");
            const saveNicknameBtn = this.wrapper.querySelector("#saveNicknameBtn");
            const cancelNicknameEditBtn = this.wrapper.querySelector("#cancelNicknameEditBtn");

            if (!nicknameBtn || !nicknameEditRow) return;

            // 载入已保存的昵称（全局唯一，与房间无关）
            nicknameText.textContent = getNickname();

            // Click nickname button to show edit row
            nicknameBtn.addEventListener("click", () => {
                nicknameEditRow.style.display = nicknameEditRow.style.display === "none" ? "flex" : "none";
                if (nicknameEditRow.style.display === "flex") {
                    nicknameInput.value = nicknameText.textContent === DEFAULT_NICKNAME ? "" : nicknameText.textContent;
                    nicknameInput.focus();
                }
            });

            // Cancel nickname edit
            cancelNicknameEditBtn.addEventListener("click", () => {
                nicknameEditRow.style.display = "none";
            });

            // Save nickname
            saveNicknameBtn.addEventListener("click", () => {
                const newNickname = setNickname(nicknameInput.value);
                nicknameText.textContent = newNickname;
                nicknameEditRow.style.display = "none";
            });

            // Save on Enter key
            nicknameInput.addEventListener("keyup", (e) => {
                if (e.key === "Enter") {
                    saveNicknameBtn.click();
                }
            });
        }

        // 昵称是全局的。面板可能在存储同步到达之前就创建好了，同步到达后刷新一次显示
        refreshNickname() {
            if (!this.wrapper) return;
            const nicknameText = this.wrapper.querySelector("#nicknameText");
            if (nicknameText) {
                nicknameText.textContent = getNickname();
            }
        }

        refreshTtsButton() {
            if (!this.ttsBtn) {
                return;
            }
            const enabled = isTtsEnabled();
            // 配色全部交给 #ttsBtn / #ttsBtn.gray 的样式，这里只切状态类
            this.ttsBtn.classList.toggle("gray", !enabled);
        }

        enableSpeechSynthesis() {
            // TTS 关着就不预热：否则关掉之后仍会跑到 speechSynthesis.speak("")
            if (!isTtsEnabled()) {
                return;
            }
            if (!extension.speechSynthesisEnabled) {
                try {
                    extension.gotTextMsg("", "", true);
                    extension.speechSynthesisEnabled = true;
                    textVoiceAudio.play();
                } catch { }
            }
        }

        setTxtMsgTouchPannelText(s) {
            let span = document.createElement('span');
            span.style.fontSize = "40px";
            span.style.lineHeight = "40px";
            span.style.color = "#312e81";
            span.style.overflowWrap = "break-word";
            span.style.textAlign = "center";
            span.textContent = s;
            this.txtMsgTouchPannel.shadowRoot.appendChild(span);
            let voiceSelect = document.createElement('select');
            this.voiceSelect = voiceSelect;
            voiceSelect.onclick = (e) => {
                e.stopPropagation();
            }
            let label = span.cloneNode(true);
            label.textContent = "You can select the voice for reading messages:";
            this.txtMsgTouchPannel.shadowRoot.appendChild(document.createElement('br'));
            this.txtMsgTouchPannel.shadowRoot.appendChild(label);
            let voices = speechSynthesis.getVoices();
            voices.forEach(function (voice, index) {
                var option = document.createElement('option');
                option.value = voice.voiceURI;
                option.textContent = voice.name + ' (' + voice.lang + ')';
                voiceSelect.appendChild(option);
            });
            voiceSelect.oninput = (e) => {
                debugLog(e);
                sendMessageToTop(MessageType.SetStorageValue, { key: "PublicMessageVoice", value: voiceSelect.value });
            }
            voiceSelect.style.fontSize = "20px";
            voiceSelect.style.height = "50px";
            voiceSelect.style.maxWidth = "100%";
            try {
                if (window.VideoTogetherStorage.PublicMessageVoice != undefined) {
                    voiceSelect.value = window.VideoTogetherStorage.PublicMessageVoice;
                } else {
                    voiceSelect.value = speechSynthesis.getVoices().find(v => v.default).voiceURI;
                }
            } catch { };
            this.txtMsgTouchPannel.shadowRoot.appendChild(voiceSelect)
        }

        ShowPannel() {
            if (!document.documentElement.contains(this.shadowWrapper)) {
                (document.body || document.documentElement).appendChild(this.shadowWrapper);
            }
        }

        Minimize(isDefault = false) {
            this.minimized = true;
            if (!isDefault) {
                this.SaveIsMinimized(true);
            }
            this.disableDefaultSize = true;
            hide(this.videoTogetherFlyPannel);
            show(this.videoTogetherSamllIcon);
        }

        Maximize(isDefault = false) {
            this.minimized = false;
            if (!isDefault) {
                this.SaveIsMinimized(false);
            }
            this.disableDefaultSize = true;
            show(this.videoTogetherFlyPannel);
            hide(this.videoTogetherSamllIcon);
            // 聊天视图一直是可见状态时不会有类型切换，这里补一次判断：
            // 一屏装得下才算看过；还有内容在视野下方就保留未读，挂提示
            if (this.txtMsgInterfaceType === 1) {
                const chatHistoryEl = select("#chatHistory");
                if (chatHistoryEl && chatHistoryEl.offsetParent !== null) {
                    requestAnimationFrame(() => {
                        const viewState = getChatViewState(chatHistoryEl);
                        const pending = viewState.unread || 0;
                        // 贴着底部（或视图本来没收起过）就说明用户没在翻历史：
                        // 恢复面板时只该落底，不该补一条「有新消息」
                        const pinnedToBottom = viewState.pinnedToBottom !== false;
                        if (!pinnedToBottom && pending > 0
                            && chatHistoryEl.scrollHeight - chatHistoryEl.clientHeight > 8) {
                            showChatNewBadge(chatHistoryEl, pending);
                            return;
                        }
                        viewState.unread = 0;
                        viewState.pinnedToBottom = true;
                        removeChatNewBadge(chatHistoryEl);
                        this.clearChatUnread();
                        chatHistoryEl.scrollTop = chatHistoryEl.scrollHeight;
                    });
                }
            }
        }

        SaveIsMinimized(minimized) {
            localStorage.setItem("VideoTogetherMinimizedHere", minimized ? 1 : 0)
        }

        Init() {
            let VideoTogetherMinimizedHere = localStorage.getItem("VideoTogetherMinimizedHere");
            if (VideoTogetherMinimizedHere == 0) {
                this.Maximize(true);
            } else if (VideoTogetherMinimizedHere == 1) {
                this.Minimize(true);
            }
        }

        InRoom() {
            try {
                speechSynthesis.getVoices();
            } catch { };
            // 换了房间：让下一次 setTxtMsgInterface 重新跑一遍副作用（重载历史）
            this.txtMsgInterfaceType = null;
            this.Maximize();
            this.inputRoomName.disabled = true;
            this.inputRoomName.style.display = "none";
            this.inputRoomNameLabel.style.display = "none";
            this.roomInputContainer.style.display = "none";
            this.videoTogetherFlyPannel.classList.remove('vt-lobby');
            this.roomNameDisplay.style.display = "inline";
            this.roomNameDisplay.textContent = this.inputRoomName.value;
            hide(this.lobbyBtnGroup);
            show(this.roomButtonGroup);
            this.exitButton.style = "";
            hide(this.inputRoomPasswordLabel);
            hide(this.inputRoomPassword);
            this.inputRoomName.placeholder = "";
            this.isInRoom = true;
            hide(this.downloadBtn)
        }

        InLobby(init = false) {
            if (!init) {
                this.Maximize();
            }
            this.inputRoomName.disabled = false;
            this.inputRoomName.style.display = "inline";
            this.inputRoomNameLabel.style.display = "inline";
            this.roomInputContainer.style.display = "flex";
            this.videoTogetherFlyPannel.classList.add('vt-lobby');
            this.roomNameDisplay.style.display = "none";
            this.inputRoomPasswordLabel.style.display = "inline-block";
            this.inputRoomPassword.style.display = "inline-block";
            this.inputRoomName.placeholder = "Name of room"
            show(this.lobbyBtnGroup);
            hide(this.roomButtonGroup);
            hide(this.easyShareCopyBtn);
            this.setTxtMsgInterface(0);
            dsply(this.downloadBtn, downloadEnabled())
            this.isInRoom = false;
        }

        CreateRoomButtonOnClick() {
            this.Maximize();
            let roomName = this.inputRoomName.value;
            let password = this.inputRoomPassword.value;
            window.videoTogetherExtension.CreateRoom(roomName, password);
        }

        JoinRoomButtonOnClick() {
            this.Maximize();
            let roomName = this.inputRoomName.value;
            let password = this.inputRoomPassword.value;
            window.videoTogetherExtension.JoinRoom(roomName, password);
        }


        UpdateStatusText(text, color) {
            updateInnnerHTML(this.statusText, text);
            // 深色底板上把命名色换成语义色，避免纯红/纯绿过暗或刺眼
            const statusColors = { red: "#dc2626", green: "#059669", orange: "#ea580c" };
            this.statusText.style.color = statusColors[color] || color;
        }
    }

    class VideoModel {
        constructor(id, duration, activatedTime, refreshTime, priority = 0) {
            this.id = id;
            this.duration = duration;
            this.activatedTime = activatedTime;
            this.refreshTime = refreshTime;
            this.priority = priority;
        }
    }

    let MessageType = {
        ActivatedVideo: 1,
        ReportVideo: 2,
        SyncMemberVideo: 3,
        SyncMasterVideo: 4,
        UpdateStatusText: 5,
        JumpToNewPage: 6,
        GetRoomData: 7,
        ChangeVoiceVolume: 8,
        ChangeVideoVolume: 9,

        FetchRequest: 13,
        FetchResponse: 14,

        SetStorageValue: 15,
        SyncStorageValue: 16,

        ExtensionInitSuccess: 17,
        // 页面主动索取一次存储快照：只靠 glue 推送会跟监听注册抢时序
        RequestStorage: 25,
        // 页面要求回收废弃的聊天分片键：只写空壳会让 key 无限增长（26 被 FetchRealUrlReq 占了）
        RemoveStorageValues: 34,

        SetTabStorage: 18,
        SetTabStorageSuccess: 19,

        UpdateRoomRequest: 20,
        CallScheduledTask: 21,

        RoomDataNotification: 22,
        UpdateMemberStatus: 23,
        TimestampV2Resp: 24,
        // EasyShareCheckSucc: 25,
        FetchRealUrlReq: 26,
        FetchRealUrlResp: 27,
        FetchRealUrlFromIframeReq: 28,
        FetchRealUrlFromIframeResp: 29,
        SendTxtMsg: 30,
        GotTxtMsg: 31,
        StartDownload: 32,
        DownloadStatus: 33,


        UpdateM3u8Files: 1001,

        SaveIndexedDb: 2001,
        ReadIndexedDb: 2002,
        SaveIndexedDbResult: 2003,
        ReadIndexedDbResult: 2004,
        RegexMatchKeysDb: 2005,
        RegexMatchKeysDbResult: 2006,
        DeleteFromIndexedDb: 2007,
        DeleteFromIndexedDbResult: 2008,
        StorageEstimate: 2009,
        StorageEstimateResult: 2010,
        ReadIndexedDbSw: 2011,
        ReadIndexedDbSwResult: 2012,
        //2013 used

        IosStorageSet: 3001,
        IosStorageSetResult: 3002,
        IosStorageGet: 3003,
        IosStorageGetResult: 3004,
        IosStorageDelete: 3005,
        IosStorageDeleteResult: 3006,
        IosStorageUsage: 3007,
        IosStorageUsageResult: 3008,
        IosStorageCompact: 3009,
        IosStorageDeletePrefix: 3010,
        IosStorageDeletePrefixResult: 3011,
    }

    let VIDEO_EXPIRED_SECOND = 10

    class VideoWrapper {
        set currentTime(v) {
            this.currentTimeSetter(v);
        }
        get currentTime() {
            return this.currentTimeGetter();
        }
        set playbackRate(v) {
            this.playbackRateSetter(v);
        }
        get playbackRate() {
            return this.playbackRateGetter();
        }
        constructor(play, pause, paused, currentTimeGetter, currentTimeSetter, duration, playbackRateGetter, playbackRateSetter) {
            this.play = play;
            this.pause = pause;
            this.paused = paused;
            this.currentTimeGetter = currentTimeGetter;
            this.currentTimeSetter = currentTimeSetter;
            this.duration = duration;
            this.playbackRateGetter = playbackRateGetter;
            this.playbackRateSetter = playbackRateSetter;
        }
    }

    class VideoTogetherExtension {

        constructor() {
            this.RoleEnum = {
                Null: 1,
                Master: 2,
                Member: 3,
            }
            this.cspBlockedHost = {};

            this.video_together_host = 'https://vt.panghair.com:5000/';
            this.video_together_main_host = 'https://vt.panghair.com:5000/';
            this.video_tag_names = ["video", "bwp-video", "fake-iframe-video"]

            this.timer = 0
            this.roomName = ""
            this.roomPassword = ""
            this.role = this.RoleEnum.Null
            this.url = ""
            this.duration = undefined
            this.waitForLoadding = false;
            this.playAfterLoadding = false;
            this.minTrip = 1e9;
            this.timeOffset = 0;
            this.lastScheduledTaskTs = 0;
            this.httpSucc = false;

            this.activatedVideo = undefined;
            this.tempUser = generateTempUserId();
            this.version = '1795877119';
            this.isMain = (window.self == window.top);
            this.UserId = undefined;

            this.callbackMap = new Map;
            this.allLinksTargetModified = false;
            this.voiceVolume = null;
            this.videoVolume = null;
            this.m3u8Files = {};
            this.m3u8DurationReCal = {};
            this.m3u8UrlTestResult = {};
            this.hasCheckedM3u8Url = {};
            this.m3u8PostWindows = {};
            this.m3u8MediaUrls = {};
            this.currentM3u8Url = undefined;
            this.ctxMemberCount = 0;
            this.downloadSpeedMb = 0;
            this.downloadPercentage = 0;
            this.currentSendingMsgId = null;

            this.isIos = undefined;
            this.speechSynthesisEnabled = false;
            // we need a common callback function to deal with all message
            this.SetTabStorageSuccessCallback = () => { };
            document.addEventListener("securitypolicyviolation", (e) => {
                try {
                    let host = (new URL(e.blockedURI)).host;
                    this.cspBlockedHost[host] = true;
                } catch (e) { }
            });
            try {
                this.CreateVideoDomObserver();
            } catch { }
            this.timer = setInterval(() => this.ScheduledTask(true), 2 * 1000);
            this.videoMap = new Map();
            let messageListenerAliveCount = 0;
            const messageListener = message => {
                messageListenerAliveCount++;
                if (message.data.context) {
                    this.tempUser = message.data.context.tempUser;
                    this.videoTitle = message.data.context.videoTitle;
                    this.voiceStatus = message.data.context.voiceStatus;
                    this.timeOffset = message.data.context.timeOffset;
                    this.ctxRole = message.data.context.ctxRole;
                    this.ctxMemberCount = message.data.context.ctxMemberCount;
                    this.ctxWsIsOpen = message.data.context.ctxWsIsOpen;
                    // 房间名只存在于加入房间的那个 frame：子 frame 的全屏聊天要靠它读同一份历史
                    if (message.data.context.ctxRoomName !== undefined) {
                        this.roomName = message.data.context.ctxRoomName;
                    }
                    // sub frame has 2 storage data source, top frame or extension.js in this frame
                    // this 2 data source should be same.
                    window.VideoTogetherStorage = message.data.context.VideoTogetherStorage;
                }
                this.processReceivedMessage(message.data.type, message.data.data, message);
            }
            window.addEventListener('message', messageListener);
            setInterval(() => {
                const currentCount = messageListenerAliveCount;
                setTimeout(() => {
                    if (currentCount == messageListenerAliveCount) {
                        // 纯推送模型下平时没有心跳消息，安静是正常的，别当错误刷屏
                        debugLog("no message received in the last 6s, re-adding listener");
                        window.addEventListener('message', messageListener);
                    }
                }, 6000);
            }, 1000);
            try {
                navigator.serviceWorker.addEventListener('message', (message) => {
                    debugLog(`Received a message from service worker: ${event.data}`);
                    this.processReceivedMessage(message.data.type, message.data.data, message);
                });
            } catch { };

            // if some element's click be invoked frequenctly, a lot of http request will be sent
            // window.addEventListener('click', message => {
            //     setTimeout(this.ScheduledTask.bind(this), 200);
            // })

            if (this.isMain) {
                try {
                    try {
                        this.RecoveryState();
                    } catch { }
                    this.EnableDraggable();

                    setTimeout(() => {
                        let allDoms = document.querySelectorAll("*");
                        for (let i = 0; i < allDoms.length; i++) {
                            const cssObj = window.getComputedStyle(allDoms[i], null);
                            if (cssObj.getPropertyValue("z-index") == 2147483647 && !allDoms[i].id.startsWith("videoTogether")) {
                                allDoms[i].style.zIndex = 2147483646;
                            }
                        }
                    }, 2000);
                } catch (e) { console.error(e) }
            }
        }

        async gotTextMsg(id, msg, prepare = false, idx = -1, audioUrl = undefined) {
            // 检查 TTS 开关：直接读存储，不再依赖 #ttsBtn 是否存在
            // （旧写法里按钮取不到就整个闸门短路，关着 TTS 也会朗读）
            if (!prepare && !isTtsEnabled()) {
                return;
            }
            if (idx > speechSynthesis.getVoices().length) {
                return;
            }
            if (!prepare && !extension.speechSynthesisEnabled) {
                windowPannel.ShowTxtMsgTouchPannel();
                for (let i = 0; i <= 1000 && !extension.speechSynthesisEnabled; i++) {
                    await new Promise(r => setTimeout(r, 100));
                }
            }
            try {
                if (id == this.currentSendingMsgId && msg == select("#textMessageInput").value) {
                    select("#textMessageInput").value = "";
                }
            } catch { }

            // iOS cannot play audio in background
            if (!isEmpty(audioUrl) && !this.isIos) {
                textVoiceAudio.src = audioUrl;
                textVoiceAudio.play();
                return;
            }

            let ssu = new SpeechSynthesisUtterance();
            ssu.text = msg;
            ssu.volume = 1;
            ssu.rate = 1;
            ssu.pitch = 1;
            if (idx == -1) {
                try {
                    ssu.voice = speechSynthesis.getVoices().find(v => v.voiceURI == window.VideoTogetherStorage.PublicMessageVoice);
                } catch { }
            } else {
                ssu.voice = speechSynthesis.getVoices()[idx];
            }
            if (!prepare) {
                let startTs = 0;
                ssu.onstart = (e => { startTs = e.timeStamp });
                ssu.onend = (e => {
                    const duration = e.timeStamp - startTs;
                    if (duration < 100) {
                        this.gotTextMsg(id, msg, prepare, idx + 1);
                    }
                });
            }
            speechSynthesis.speak(ssu);
        }

        setRole(role) {
            let setRoleText = text => {
                updateInnnerHTML(window.videoTogetherFlyPannel.videoTogetherRoleText, text);
            }
            this.role = role
            switch (role) {
                case this.RoleEnum.Master:
                    setRoleText("Host");
                    break;
                case this.RoleEnum.Member:
                    setRoleText("Member");
                    break;
                default:
                    setRoleText("");
                    break;
            }
        }

        async generateEasyShareLink(china = false) {
            const path = `${language}/easyshare.html?VideoTogetherRole=3&VideoTogetherRoomName=${this.roomName}&VideoTogetherTimestamp=9999999999&VideoTogetherUrl=&VideoTogetherPassword=${this.password}`;
            if (china) {
                return getCdnPath(await getEasyShareHostChina(), path);
            } else {
                return getCdnPath('https://videotogether.github.io', path);
            }
        }

        async Fetch(url, method = 'GET', data = null) {
            if (!extension.isMain) {
                console.error("fetch in child");
                throw new Error("fetch in child");
            }
            url = new URL(url);
            url.searchParams.set("version", this.version);
            try {
                url.searchParams.set("language", language);
                url.searchParams.set("voiceStatus", this.isMain ? Voice.status : this.voiceStatus);
                url.searchParams.set("loaddingVersion", window.VideoTogetherStorage.LoaddingVersion);
                url.searchParams.set("runtimeType", window.VideoTogetherStorage.UserscriptType);
            } catch (e) { }
            try {
                url.searchParams.set("userId", window.VideoTogetherStorage.PublicUserId);
            } catch (e) { }
            url = url.toString();
            let host = (new URL(url)).host;
            if (this.cspBlockedHost[host] || url.startsWith('http:')) {
                let id = generateUUID()
                return await new Promise((resolve, reject) => {
                    this.callbackMap.set(id, (data) => {
                        if (data.data) {
                            resolve({ json: () => data.data, status: 200 });
                        } else {
                            reject(new Error(data.error));
                        }
                        this.callbackMap.delete(id);
                    })
                    sendMessageToTop(MessageType.FetchRequest, {
                        id: id,
                        url: url.toString(),
                        method: method,
                        data: data,
                    });
                    setTimeout(() => {
                        try {
                            if (this.callbackMap.has(id)) {
                                this.callbackMap.get(id)({ error: "timeout" });
                            }
                        } finally {
                            this.callbackMap.delete(id);
                        }
                    }, 20000);
                });
            }

            try {
                if (/\{\s+\[native code\]/.test(Function.prototype.toString.call(window.fetch))) {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 10000);
                    return await window.fetch(url, {
                        method: method,
                        body: data == null ? undefined : JSON.stringify(data),
                        signal: controller.signal
                    });
                } else {
                    GetNativeFunction();
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 10000);
                    return await Global.NativeFetch.call(window, url, {
                        method: method,
                        body: data == null ? undefined : JSON.stringify(data),
                        signal: controller.signal
                    });
                }
            } catch (e) {
                const host = new URL(extension.video_together_host);
                const requestUrl = new URL(url);
                if (host.hostname == requestUrl.hostname) {
                    extension.httpSucc = false;
                }
                throw e;
            }
        }

        async ForEachVideo(func) {
            try {
                if (window.location.hostname.endsWith("iqiyi.com")) {
                    let video = document.querySelector('.iqp-player-videolayer-inner > video');
                    if (video != null) {
                        video.VideoTogetherChoosed = true;
                        try { await func(video) } catch { };
                    }
                }
                // disneyplus
                if (window.location.hostname.endsWith("disneyplus.com")) {
                    try {
                        let ff = document.querySelector('.ff-10sec-icon');
                        let rr = document.querySelector('.rwd-10sec-icon');
                        let video = document.querySelector('video');
                        if (ff && rr && video) {
                            if (!video.videoTogetherVideoWrapper) {
                                video.videoTogetherVideoWrapper = new VideoWrapper();
                            }
                            let videoWrapper = video.videoTogetherVideoWrapper;
                            videoWrapper.play = async () => await video.play();
                            videoWrapper.pause = async () => await video.pause();
                            videoWrapper.paused = video.paused
                            videoWrapper.currentTimeGetter = () => video.currentTime;
                            videoWrapper.currentTimeSetter = (v) => {
                                let isFf = v > video.currentTime;
                                let d = Math.abs(v - video.currentTime);
                                let clickTime = parseInt(d / 10);
                                if (clickTime > 0) {
                                    debugLog(clickTime);
                                }
                                for (let i = 0; i < clickTime; i++) {
                                    isFf ? ff.click() : rr.click();
                                }
                                setTimeout(() => {
                                    isFf ? ff.click() : rr.click();
                                    if (!isVideoLoadded(video)) {
                                        debugLog("loading");
                                        ff.click();
                                        rr.click();
                                    }
                                    setTimeout(() => {
                                        if (isVideoLoadded(video)) {
                                            video.currentTime = v;
                                        }
                                    }, 100);
                                }, 200);
                            }
                            videoWrapper.duration = video.duration;
                            videoWrapper.playbackRateGetter = () => video.playbackRate;
                            videoWrapper.playbackRateSetter = (v) => { video.playbackRate = v };
                            await func(videoWrapper);
                        }
                    } catch (e) { }
                }
                // Netflix
                if (window.location.hostname.endsWith("netflix.com")) {
                    try {
                        let videoPlayer = netflix.appContext.state.playerApp.getAPI().videoPlayer;
                        let player = videoPlayer.getVideoPlayerBySessionId(videoPlayer.getAllPlayerSessionIds()[0]);
                        if (!player.videoTogetherVideoWrapper) {
                            player.videoTogetherVideoWrapper = new VideoWrapper();
                        }
                        let videoWrapper = player.videoTogetherVideoWrapper;
                        videoWrapper.play = async () => await player.play();
                        videoWrapper.pause = async () => await player.pause();
                        videoWrapper.paused = player.isPaused()
                        videoWrapper.currentTimeGetter = () => player.getCurrentTime() / 1000;
                        videoWrapper.currentTimeSetter = (v) => player.seek(1000 * v);
                        videoWrapper.duration = player.getDuration() / 1000;
                        videoWrapper.playbackRateGetter = () => player.getPlaybackRate();
                        videoWrapper.playbackRateSetter = (v) => { player.setPlaybackRate(v) };
                        await func(videoWrapper);
                    } catch (e) { }
                }
                // 百度网盘
                if (window.location.host.includes('pan.baidu.com')) {
                    if (!this.BaiduPanPlayer) {
                        try {
                            if (document.querySelector('.vjs-controls-enabled').player != undefined) {
                                this.BaiduPanPlayer = document.querySelector('.vjs-controls-enabled').player;
                            }
                        } catch { }
                    }
                    if (this.BaiduPanPlayer) {
                        if (!this.BaiduPanPlayer.videoTogetherVideoWrapper) {
                            this.BaiduPanPlayer.videoTogetherVideoWrapper = new VideoWrapper();
                        }
                        let videoWrapper = this.BaiduPanPlayer.videoTogetherVideoWrapper;
                        videoWrapper.play = async () => await this.BaiduPanPlayer.play();
                        videoWrapper.pause = async () => await this.BaiduPanPlayer.pause();
                        videoWrapper.paused = this.BaiduPanPlayer.paused();
                        videoWrapper.currentTimeGetter = () => this.BaiduPanPlayer.currentTime();
                        videoWrapper.currentTimeSetter = (v) => this.BaiduPanPlayer.currentTime(v);
                        videoWrapper.duration = this.BaiduPanPlayer.duration();
                        videoWrapper.playbackRateGetter = () => this.BaiduPanPlayer.playbackRate();
                        videoWrapper.playbackRateSetter = (v) => this.BaiduPanPlayer.playbackRate(v);
                        await func(videoWrapper);
                    }
                }
            } catch (e) { }
            try {
                // 腾讯视频
                if (window.__PLAYER__ != undefined) {
                    if (window.__PLAYER__.videoTogetherVideoWrapper == undefined) {
                        window.__PLAYER__.videoTogetherVideoWrapper = new VideoWrapper();
                    }
                    let videoWrapper = window.__PLAYER__.videoTogetherVideoWrapper;
                    videoWrapper.play = async () => await window.__PLAYER__.corePlayer.play();
                    videoWrapper.pause = async () => await window.__PLAYER__.corePlayer.pause();
                    videoWrapper.paused = window.__PLAYER__.paused;
                    videoWrapper.currentTimeGetter = () => window.__PLAYER__.currentVideoInfo.playtime;
                    videoWrapper.currentTimeSetter = (v) => { if (!videoWrapper.videoTogetherPaused) { window.__PLAYER__.seek(v) } };
                    videoWrapper.duration = window.__PLAYER__.currentVideoInfo.duration;
                    videoWrapper.playbackRateGetter = () => window.__PLAYER__.playbackRate;
                    videoWrapper.playbackRateSetter = (v) => window.__PLAYER__.playbackRate = v;
                    await func(videoWrapper);
                }
            } catch (e) { };

            this.video_tag_names.forEach(async tag => {
                let videos = document.getElementsByTagName(tag);
                for (let i = 0; i < videos.length; i++) {
                    try {
                        try {
                            if (videos[i].VideoTogetherDisabled) {
                                continue;
                            }
                        } catch { };
                        try {
                            if (window.location.hostname.endsWith('bilibili.com')) {
                                if (!!videos[i].closest('div.video-page-card-small') || !!videos[i].closest('div.feed-card')) {
                                    // this is a thumbnail video
                                    continue
                                }
                            }
                        } catch { }
                        await func(videos[i]);
                    } catch (e) { console.error(e) };
                }
            });
        }

        sendMessageToSonWithContext(type, data) {
            if (this.isMain) {
                this.ctxRole = this.role;
            }
            let iframs = document.getElementsByTagName("iframe");
            for (let i = 0; i < iframs.length; i++) {
                PostMessage(iframs[i].contentWindow, {
                    source: "VideoTogether",
                    type: type,
                    data: data,
                    context: {
                        tempUser: this.tempUser,
                        videoTitle: this.isMain ? document.title : this.videoTitle,
                        voiceStatus: this.isMain ? Voice.status : this.voiceStatus,
                        VideoTogetherStorage: window.VideoTogetherStorage,
                        timeOffset: this.timeOffset,
                        ctxRole: this.ctxRole,
                        ctxMemberCount: this.ctxMemberCount,
                        ctxWsIsOpen: this.ctxWsIsOpen,
                        ctxRoomName: this.roomName
                    }
                });
                // console.info("send ", type, iframs[i].contentWindow, data)
            }
        }

        async FetchRemoteRealUrl(m3u8Url, idx, originUrl) {
            if (realUrlCache[originUrl] != undefined) {
                return realUrlCache[originUrl];
            }
            if (this.isMain) {
                WS.urlReq(m3u8Url, idx, originUrl);
            } else {
                sendMessageToTop(MessageType.FetchRealUrlFromIframeReq, { m3u8Url: m3u8Url, idx: idx, origin: originUrl });
            }

            return new Promise((res, rej) => {
                let id = setInterval(() => {
                    if (realUrlCache[originUrl] != undefined) {
                        res(realUrlCache[originUrl]);
                        clearInterval(id);
                    }
                }, 200);
                setTimeout(() => {
                    clearInterval(id);
                    rej(null);
                }, 3000);
            });
        }

        async FetchRemoteM3u8Content(m3u8Url) {
            if (m3u8ContentCache[m3u8Url] != undefined) {
                return m3u8ContentCache[m3u8Url];
            }
            WS.m3u8ContentReq(m3u8Url);
            return new Promise((res, rej) => {
                let id = setInterval(() => {
                    if (m3u8ContentCache[m3u8Url] != undefined) {
                        res(m3u8ContentCache[m3u8Url]);
                        clearInterval(id);
                    }
                })
                setTimeout(() => {
                    clearInterval(id);
                    rej(null);
                }, 3000)
            })
        }

        GetM3u8Content(m3u8Url) {
            let m3u8Content = "";
            for (let id in this.m3u8Files) {
                this.m3u8Files[id].forEach(m3u8 => {
                    if (m3u8Url == m3u8.m3u8Url) {
                        m3u8Content = m3u8.m3u8Content;
                    }
                })
            }
            return m3u8Content;
        }

        GetM3u8WindowId(m3u8Url) {
            let windowId = undefined;
            for (let id in this.m3u8Files) {
                this.m3u8Files[id].forEach(m3u8 => {
                    if (m3u8Url == m3u8.m3u8Url) {
                        windowId = id;
                    }
                })
            }
            return windowId;
        }

        UrlRequest(m3u8Url, idx, origin) {
            for (let id in this.m3u8Files) {
                this.m3u8Files[id].forEach(m3u8 => {
                    if (m3u8Url == m3u8.m3u8Url) {
                        let urls = extractMediaUrls(m3u8.m3u8Content, m3u8.m3u8Url);
                        let url = urls[idx];
                        sendMessageTo(this.m3u8PostWindows[id], MessageType.FetchRealUrlReq, { url: url, origin: origin });
                    }
                })
            }
        }

        async testM3u8OrVideoUrl(testUrl) {
            const onsecuritypolicyviolation = (e) => {
                if (e.blockedURI == testUrl) {
                    // m3u8 can always be fetched, because hls.js
                    this.m3u8UrlTestResult[testUrl] = 'video'
                }
            }
            document.addEventListener("securitypolicyviolation", onsecuritypolicyviolation)
            if (this.m3u8UrlTestResult[testUrl] != undefined) {
                return this.m3u8UrlTestResult[testUrl];
            }
            function limitStream(stream, limit) {
                const reader = stream.getReader();
                let bytesRead = 0;

                return new ReadableStream({
                    async pull(controller) {
                        const { value, done } = await reader.read();

                        if (done || bytesRead >= limit) {
                            controller.close();
                            return;
                        }

                        bytesRead += value.byteLength;
                        controller.enqueue(value);
                    },

                    cancel(reason) {
                        reader.cancel(reason);
                    }
                });
            }

            return new Promise((res, rej) => {
                const rtnType = (tp) => {
                    if (this.m3u8UrlTestResult[testUrl] == undefined) {
                        this.m3u8UrlTestResult[testUrl] = tp
                    }
                    res(this.m3u8UrlTestResult[testUrl])
                }
                const abortController = new AbortController();
                VideoTogetherFetch(testUrl, { signal: abortController.signal }).then(response => {
                    const contentType = response.headers.get('Content-Type')
                    if (contentType.startsWith('video/')) {
                        rtnType('video');
                    }
                    const limitedStream = limitStream(response.body, 1024); // Limit to 1024 bytes
                    return new Response(limitedStream, { headers: response.headers });
                }).then(r => r.text())
                    .then(async txt => {
                        abortController.abort();
                        if (isM3U8(txt)) {
                            rtnType('m3u8');
                        } else {
                            rtnType('video');
                        }
                    }).catch(e => {
                        if (testUrl.startsWith('blob')) {
                            rtnType('unknown');
                        } else {
                            rtnType('video');
                        }
                    }).finally(() => {
                        document.removeEventListener("securitypolicyviolation", onsecuritypolicyviolation)
                    })
            })
        }

        // download
        GetAllM3u8SegUrls(m3u8Url) {
            for (let id in this.m3u8Files) {
                for (let mid in this.m3u8Files[id]) {
                    let m3u8 = this.m3u8Files[id][mid]
                    if (m3u8Url == m3u8.m3u8Url) {
                        return extractMediaUrls(m3u8.m3u8Content, m3u8.m3u8Url);
                    }
                }
            }
        }

        // end of download

        UpdateStatusText(text, color) {
            if (window.self != window.top) {
                sendMessageToTop(MessageType.UpdateStatusText, { text: text + "", color: color });
            } else {
                window.videoTogetherFlyPannel.UpdateStatusText(text + "", color);
            }
        }

        async processReceivedMessage(type, data, _msg) {
            let _this = this;
            // console.info("get ", type, window.location, data);
            switch (type) {
                case MessageType.CallScheduledTask:
                    this.ScheduledTask();
                    break;
                case MessageType.ActivatedVideo:
                    if (this.activatedVideo == undefined || this.activatedVideo.activatedTime < data.activatedTime) {
                        this.activatedVideo = data;
                    }
                    break;
                case MessageType.ReportVideo:
                    this.videoMap.set(data.id, data);
                    break;
                case MessageType.SyncMasterVideo:
                    this.ForEachVideo(async video => {
                        if (video.VideoTogetherVideoId == data.video.id) {
                            try {
                                await this.SyncMasterVideo(data, video);
                            } catch (e) {
                                this.UpdateStatusText(e, "red");
                            }
                        }
                    })
                    this.sendMessageToSonWithContext(type, data);
                    break;
                case MessageType.UpdateRoomRequest:
                    let m3u8Url = undefined;
                    try {
                        let d = NaN;
                        let selected = null;
                        for (let id in this.m3u8Files) {
                            this.m3u8Files[id].forEach(m3u8 => {
                                // here m3u8Url may be empty, may caused by the new response
                                // from limitedstream, but we have a new fetch after that,
                                // so we can always get the correct url.
                                if (isNaN(d) || Math.abs(data.duration - m3u8.duration) <= d) {
                                    d = Math.abs(data.duration - m3u8.duration);
                                    selected = m3u8;
                                }
                                return;
                            })
                        }
                        if (d < 3 || d / data.duration < 0.03) {
                            m3u8Url = selected.m3u8Url;
                        }
                    } catch { }
                    if (data.m3u8Url == undefined) {
                        data.m3u8Url = m3u8Url;
                    } else {
                    }// data.m3u8Url may be a video file

                    if (data.m3u8UrlType == 'video') {
                        this.downloadM3u8Url = data.m3u8Url;
                        this.downloadM3u8UrlType = 'video';
                        this.downloadDuration = data.duration;
                    } else {
                        if (m3u8Url != undefined) {
                            this.downloadM3u8Url = m3u8Url;
                            this.downloadDuration = data.duration;
                            this.downloadM3u8UrlType = 'm3u8'; // video or other
                        } else {
                            this.downloadM3u8Url = undefined;
                            this.downloadDuration = undefined;
                        }
                    }


                    if (!isEasyShareEnabled()) {
                        data.m3u8Url = "";
                    }
                    try {
                        function showEasyShareCopyBtn() {
                            if (language == 'zh-cn') {
                                getCdnConfig(encodedChinaCdnA).then(() => show(windowPannel.easyShareCopyBtn));
                            } else {
                                show(windowPannel.easyShareCopyBtn);
                            }
                        }
                        if (!isEmpty(data.m3u8Url) && isEasyShareEnabled()) {
                            this.currentM3u8Url = data.m3u8Url;
                            showEasyShareCopyBtn();
                        } else {
                            this.currentM3u8Url = undefined;
                            if (isWeb()) {
                                showEasyShareCopyBtn();
                            } else {
                                hide(windowPannel.easyShareCopyBtn);
                            }
                        }
                    } catch { };
                    try {
                        await this.UpdateRoom(data.name, data.password, data.url, data.playbackRate, data.currentTime, data.paused, data.duration, data.localTimestamp, data.m3u8Url);
                        if (this.waitForLoadding) {
                            this.UpdateStatusText("wait for memeber loading", "red");
                        } else {
                            _this.UpdateStatusText("Sync " + _this.GetDisplayTimeText(), "green");
                        }
                    } catch (e) {
                        this.UpdateStatusText(e, "red");
                    }
                    break;
                case MessageType.SyncMemberVideo:
                    this.ForEachVideo(async video => {
                        if (video.VideoTogetherVideoId == data.video.id) {
                            try {
                                await this.SyncMemberVideo(data, video);
                            } catch (e) {
                                _this.UpdateStatusText(e, "red");
                            }
                        }
                    })
                    this.sendMessageToSonWithContext(type, data);
                    break;
                case MessageType.GetRoomData:
                    this.duration = data["duration"];
                    break;
                case MessageType.UpdateStatusText:
                    window.videoTogetherFlyPannel.UpdateStatusText(data.text, data.color);
                    break;
                case MessageType.JumpToNewPage:
                    window.location = data.url;
                    let currentUrl = new URL(window.location);
                    let newUrl = new URL(data.url);
                    if (newUrl.hash != "") {
                        currentUrl.hash = "";
                        newUrl.hash = "";
                        if (currentUrl.href == newUrl.href) {
                            extension.url = data.url;
                            // window.location.reload();// for hash change
                        }
                    }
                    break;
                case MessageType.ChangeVideoVolume:
                    this.ForEachVideo(video => {
                        video.volume = data.volume;
                    });
                    this.sendMessageToSonWithContext(type, data);
                    break;
                case MessageType.FetchResponse: {
                    try {
                        this.callbackMap.get(data.id)(data);
                    } catch { };
                    break;
                }
                case MessageType.SyncStorageValue: {
                    const firstSync = (window.VideoTogetherSettingEnabled == undefined)
                    // 增量推送只带发生变化的 key：合并进已有镜像，再把 data 换成合并后的全量视图，
                    // 后面「PublicUserId 是否为空 / 语音角色 / 下载状态」这些判断才不会因为缺 key 误判
                    // glue 用「值置为 undefined」表示某个 key 已被回收，先把它从镜像里摘掉
                    // 否则删除只发生在磁盘上，镜像里还留着空壳 key，分片枚举会把它们数回来
                    try {
                        const removedKeys = Object.keys(data).filter(k => data[k] === undefined);
                        for (let i = 0; i < removedKeys.length; i++) {
                            delete data[removedKeys[i]];
                            if (window.VideoTogetherStorage) {
                                delete window.VideoTogetherStorage[removedKeys[i]];
                            }
                        }
                    } catch { }
                    window.VideoTogetherStorage = Object.assign(window.VideoTogetherStorage || {}, data);
                    data = window.VideoTogetherStorage;
                    // 昵称与 TTS 按钮状态在子 frame 里也要跟着更新，所以放在 isMain 早退之前
                    try {
                        if (windowPannel && windowPannel.refreshNickname) {
                            windowPannel.refreshNickname();
                        }
                    } catch { };
                    if (!this.isMain) {
                        return;
                    }
                    try {
                        if (window.VideoTogetherStorage.PublicNextDownload.url == window.location.href
                            && this.HasDownload != true) {
                            const a = document.createElement("a");
                            a.href = window.VideoTogetherStorage.PublicNextDownload.url;
                            a.download = window.VideoTogetherStorage.PublicNextDownload.filename;
                            a.click();
                            this.HasDownload = true;
                        }
                    } catch { }
                    try {
                        if (!this.RecoveryStateFromTab) {
                            this.RecoveryStateFromTab = true;
                            this.RecoveryState()
                        }
                    } catch (e) { };
                    try {
                        if (data.PublicMessageVoice != null && windowPannel && windowPannel.voiceSelect) {
                            windowPannel.voiceSelect.value = data.PublicMessageVoice;
                        }
                    } catch { };
                    try {
                        const ttsPanel = window.videoTogetherFlyPannel || windowPannel;
                        if (ttsPanel && ttsPanel.refreshTtsButton) {
                            ttsPanel.refreshTtsButton();
                        }
                    } catch { };
                    if (window.videoTogetherFlyPannel && !window.videoTogetherFlyPannel.disableDefaultSize && firstSync) {
                        if (data.MinimiseDefault) {
                            window.videoTogetherFlyPannel.Minimize(true);
                        } else {
                            window.videoTogetherFlyPannel.Maximize(true);
                        }
                    }
                    if (typeof (data.PublicUserId) != 'string' || data.PublicUserId.length < 5) {
                        sendMessageToTop(MessageType.SetStorageValue, { key: "PublicUserId", value: generateUUID() });
                    }
                    try {
                        if (firstSync) {
                            if (!isWeb()) {
                                window.videoTogetherFlyPannel.videoTogetherSetting.href = "https://videotogether.github.io/setting/v2.html";
                                show(select('#videoTogetherSetting'));
                            } else {
                                // website
                                if (window.videoTogetherWebsiteSettingUrl != undefined) {
                                    window.videoTogetherFlyPannel.videoTogetherSetting.href = window.videoTogetherWebsiteSettingUrl;
                                    show(select('#videoTogetherSetting'));
                                }
                            }
                        }
                    } catch (e) { }
                    try {
                        dsply(select('#downloadBtn'), downloadEnabled() && !windowPannel.isInRoom)
                    } catch { }
                    window.VideoTogetherSettingEnabled = true;
                    break;
                }
                case MessageType.SetTabStorageSuccess: {
                    this.SetTabStorageSuccessCallback();
                    break;
                }
                case MessageType.RoomDataNotification: {
                    if (data['uuid'] != "") {
                        roomUuid = data['uuid'];
                    }
                    // 赞助商背景（大厅页那张广告图）不再渲染
                    changeMemberCount(data['memberCount'])
                    break;
                }
                case MessageType.UpdateMemberStatus: {
                    WS.updateMember(this.roomName, this.password, data.isLoadding, this.url);
                    break;
                }
                case MessageType.TimestampV2Resp: {
                    let l1 = data['data']['sendLocalTimestamp'];
                    let s1 = data['data']['receiveServerTimestamp'];
                    let s2 = data['data']['sendServerTimestamp'];
                    let l2 = data['ts']
                    this.UpdateTimestampIfneeded(s1, l1, l2 - s2 + s1);
                    break;
                }
                case MessageType.UpdateM3u8Files: {
                    data['m3u8Files'].forEach(m3u8 => {
                        try {
                            function calculateM3U8Duration(textContent) {
                                let totalDuration = 0;
                                const lines = textContent.split('\n');

                                for (let i = 0; i < lines.length; i++) {
                                    if (lines[i].startsWith('#EXTINF:')) {
                                        if (i + 1 >= lines.length || lines[i + 1].startsWith('#')) {
                                            continue;
                                        }
                                        let durationLine = lines[i];
                                        let durationParts = durationLine.split(':');
                                        if (durationParts.length > 1) {
                                            let durationValue = durationParts[1].split(',')[0];
                                            let duration = parseFloat(durationValue);
                                            if (!isNaN(duration)) {
                                                totalDuration += duration;
                                            }
                                        }
                                    }
                                }
                                return totalDuration;
                            }

                            const cyrb53 = (str, seed = 0) => {
                                let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
                                for (let i = 0, ch; i < str.length; i++) {
                                    ch = str.charCodeAt(i);
                                    h1 = Math.imul(h1 ^ ch, 2654435761);
                                    h2 = Math.imul(h2 ^ ch, 1597334677);
                                }
                                h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
                                h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
                                h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
                                h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);

                                return 4294967296 * (2097151 & h2) + (h1 >>> 0);
                            };
                            if (m3u8.m3u8Url.startsWith("data:")) {
                                m3u8.m3u8Url = `${cyrb53(m3u8.m3u8Url)}`;
                            }
                            if (this.m3u8DurationReCal[m3u8.m3u8Url] == undefined) {
                                this.m3u8DurationReCal[m3u8.m3u8Url] = calculateM3U8Duration(m3u8.m3u8Content);
                            }
                            m3u8.duration = this.m3u8DurationReCal[m3u8.m3u8Url];
                        } catch { }
                    })
                    this.m3u8Files[data['id']] = data['m3u8Files'];
                    this.m3u8PostWindows[data['id']] = _msg.source;
                    break;
                }
                case MessageType.FetchRealUrlReq: {
                    debugLog(data);
                    if (realUrlCache[data.url] == undefined) {
                        const controller = new AbortController();
                        let r = await Fetch(data.url, {
                            method: "GET",
                            signal: controller.signal
                        });
                        controller.abort();
                        realUrlCache[data.url] = r.url;
                    }
                    sendMessageToTop(MessageType.FetchRealUrlResp, { origin: data.origin, real: realUrlCache[data.url] });
                    break;
                }
                case MessageType.FetchRealUrlResp: {
                    debugLog(data);
                    WS.urlResp(data.origin, data.real);
                    break;
                }
                case MessageType.FetchRealUrlFromIframeReq: {
                    let real = await extension.FetchRemoteRealUrl(data.m3u8Url, data.idx, data.origin);
                    sendMessageTo(_msg.source, MessageType.FetchRealUrlFromIframeResp, { origin: data.origin, real: real });
                    break;
                }
                case MessageType.FetchRealUrlFromIframeResp: {
                    realUrlCache[data.origin] = data.real;
                    break;
                }
                case MessageType.SendTxtMsg: {
                    WS.sendTextMessage(data.currentSendingMsgId, data.value);
                    break;
                }
                case MessageType.GotTxtMsg: {
                    try {
                        GotTxtMsgCallback(data.id, data.msg, data.self);
                    } catch { };
                    this.sendMessageToSonWithContext(MessageType.GotTxtMsg, data);
                    break;
                }
                case MessageType.ReadIndexedDbSw: {
                    const result = await readFromIndexedDB(data.table, data.key);
                    data.data = result
                    navigator.serviceWorker.controller.postMessage({
                        source: "VideoTogether",
                        type: 2012,
                        data: data
                    });
                    break;
                }
                case MessageType.StartDownload: {
                    startDownload(data.m3u8Url, data.m3u8Content, data.urls, data.title, data.pageUrl);
                    setInterval(() => {
                        sendMessageToTop(MessageType.DownloadStatus, {
                            downloadSpeedMb: this.downloadSpeedMb,
                            downloadPercentage: this.downloadPercentage
                        })
                    }, 1000)
                    break;
                }
                case MessageType.DownloadStatus: {
                    extension.downloadSpeedMb = data.downloadSpeedMb;
                    extension.downloadPercentage = data.downloadPercentage;
                    if (extension.downloadPercentage == 100) {
                        if (this.downloadM3u8Completed != true) {
                            this.downloadM3u8Completed = true;
                            extension.Fetch(extension.video_together_host + "/beta/counter?key=download_m3u8_completed")
                        }
                        hide(select("#downloadingAlert"))
                        show(select("#downloadCompleted"))
                    }
                    select("#downloadStatus").innerText = extension.downloadPercentage + "% "
                    select("#downloadSpeed").innerText = extension.downloadSpeedMb.toFixed(2) + "MB/s"
                    select("#downloadProgressBar").value = extension.downloadPercentage
                    break;
                }
                default:
                    // console.info("unhandled message:", type, data)
                    break;
            }
        }

        openAllLinksInSelf() {
            let hrefs = document.getElementsByTagName("a");
            for (let i = 0; i < hrefs.length; i++) {
                hrefs[i].target = "_self";
            }
        }

        async RunWithRetry(func, count) {
            for (let i = 0; i < count; i++) {
                try {
                    return await func();
                } catch (e) { };
            }
        }

        setActivatedVideoDom(videoDom) {
            if (videoDom.VideoTogetherVideoId == undefined) {
                videoDom.VideoTogetherVideoId = generateUUID();
            }
            sendMessageToTop(MessageType.ActivatedVideo, new VideoModel(videoDom.VideoTogetherVideoId, videoDom.duration, Date.now() / 1000, Date.now() / 1000));
        }

        addListenerMulti(el, s, fn) {
            s.split(' ').forEach(e => el.addEventListener(e, fn, false));
        }

        VideoClicked(e) {
            console.info("vide event: ", e.type);
            // maybe we need to check if the event is activated by user interaction
            this.setActivatedVideoDom(e.target);
            if (!isLimited()) {
                sendMessageToTop(MessageType.CallScheduledTask, {});
            }
        }

        AddVideoListener(videoDom) {
            if (this.VideoClickedListener == undefined) {
                this.VideoClickedListener = this.VideoClicked.bind(this)
            }
            this.addListenerMulti(videoDom, "play pause seeked", this.VideoClickedListener);
        }

        CreateVideoDomObserver() {
            let _this = this;
            let observer = new WebKitMutationObserver(function (mutations) {
                mutations.forEach(function (mutation) {
                    for (let i = 0; i < mutation.addedNodes.length; i++) {
                        if (mutation.addedNodes[i].tagName == "VIDEO" || mutation.addedNodes[i].tagName == "BWP-VIDEO") {
                            try {
                                _this.AddVideoListener(mutation.addedNodes[i]);
                            } catch { }
                        }
                        try {
                            let videos = mutation.addedNodes[i].querySelectorAll("video");
                            [...videos].forEach(v => _this.AddVideoListener(v));
                        } catch { }
                        try {
                            if (extension.isMain && window.VideoTogetherStorage.OpenAllLinksInSelf != false && _this.role != _this.RoleEnum.Null) {
                                if (mutation.addedNodes[i].tagName == "A") {
                                    mutation.addedNodes[i].target = "_self";
                                }
                                let links = mutation.addedNodes[i].getElementsByTagName("a");
                                for (let i = 0; i < links.length; i++) {
                                    links[i].target = "_self";
                                }
                            }
                        } catch { }
                    }
                });
            });
            observer.observe(document.body || document.documentElement, { childList: true, subtree: true })
            this.video_tag_names.forEach(vTag => {
                let videos = document.getElementsByTagName(vTag);
                for (let i = 0; i < videos.length; i++) {
                    this.AddVideoListener(videos[i]);
                }
            })
        }

        getLocalTimestamp() {
            return Date.now() / 1000 + this.timeOffset;
        }

        async SyncTimeWithServer(url = null) {
            if (url == null) {
                url = this.video_together_host;
            }
            let startTime = Date.now() / 1000;
            let response = await this.Fetch(url + "/timestamp");
            let endTime = Date.now() / 1000;
            let data = await this.CheckResponse(response);
            this.httpSucc = true
            this.video_together_host = url;
            this.UpdateTimestampIfneeded(data["timestamp"], startTime, endTime);
            sendMessageToTop(MessageType.SetStorageValue, { key: "PublicVtVersion", value: data["vtVersion"] });
        }

        RecoveryState() {
            function RecoveryStateFrom(getFunc) {
                let vtRole = getFunc("VideoTogetherRole");
                let vtUrl = getFunc("VideoTogetherUrl");
                let vtRoomName = getFunc("VideoTogetherRoomName");
                let timestamp = parseFloat(getFunc("VideoTogetherTimestamp"));
                let password = getFunc("VideoTogetherPassword");
                let voice = getFunc("VideoTogetherVoice");
                if (timestamp + 60 < Date.now() / 1000) {
                    return;
                }

                if (vtUrl != null && vtRoomName != null) {
                    if (vtRole == this.RoleEnum.Member || vtRole == this.RoleEnum.Master) {
                        this.setRole(parseInt(vtRole));
                        this.url = vtUrl;
                        this.roomName = vtRoomName;
                        this.password = password;
                        window.videoTogetherFlyPannel.inputRoomName.value = vtRoomName;
                        window.videoTogetherFlyPannel.inputRoomPassword.value = password;
                        window.videoTogetherFlyPannel.InRoom();
                        switch (voice) {
                            case VoiceStatus.MUTED:
                                Voice.join("", vtRoomName, true);
                                break;
                            case VoiceStatus.UNMUTED:
                                Voice.join("", vtRoomName, false);
                                break;
                            default:
                                Voice.status = VoiceStatus.STOP;
                                break;
                        }
                    }
                }
            }

            let url = new URL(window.location);
            if (window.VideoTogetherStorage != undefined && window.VideoTogetherStorage.VideoTogetherTabStorageEnabled) {
                try {
                    RecoveryStateFrom.bind(this)(key => window.VideoTogetherStorage.VideoTogetherTabStorage[key]);
                } catch { };
                return;
            }
            let localTimestamp = window.sessionStorage.getItem("VideoTogetherTimestamp");
            let urlTimestamp = url.searchParams.get("VideoTogetherTimestamp");
            if (localTimestamp == null && urlTimestamp == null) {
                return;
            } else if (localTimestamp == null) {
                RecoveryStateFrom.bind(this)(key => url.searchParams.get(key));
            } else if (urlTimestamp == null) {
                RecoveryStateFrom.bind(this)(key => window.sessionStorage.getItem(key));
            } else if (parseFloat(localTimestamp) >= parseFloat(urlTimestamp)) {
                RecoveryStateFrom.bind(this)(key => window.sessionStorage.getItem(key));
            } else {
                RecoveryStateFrom.bind(this)(key => url.searchParams.get(key));
            }
        }

        async JoinRoom(name, password) {
            if (name == "") {
                popupError("Please input room name")
                return;
            }
            try {
                this.tempUser = generateTempUserId();
                this.roomName = name;
                this.password = password;
                this.setRole(this.RoleEnum.Member);
                window.videoTogetherFlyPannel.InRoom();
            } catch (e) {
                this.UpdateStatusText(e, "red");
            }
        }

        exitRoom() {
            this.voiceVolume = null;
            this.videoVolume = null;
            roomUuid = null;
            WS.disconnect();
            Voice.stop();
            show(select('#mainPannel'));
            hide(select('#voicePannel'));
            this.duration = undefined;
            window.videoTogetherFlyPannel.inputRoomName.value = "";
            window.videoTogetherFlyPannel.inputRoomPassword.value = "";
            this.roomName = "";
            this.setRole(this.RoleEnum.Null);
            window.videoTogetherFlyPannel.InLobby();
            let state = this.GetRoomState("");
            sendMessageToTop(MessageType.SetTabStorage, state);
            this.SaveStateToSessionStorageWhenSameOrigin("");
        }

        getVoiceVolume() {
            if (this.voiceVolume != null) {
                return this.voiceVolume;
            }
            try {
                if (window.VideoTogetherStorage.VideoTogetherTabStorage.VoiceVolume != null) {
                    return window.VideoTogetherStorage.VideoTogetherTabStorage.VoiceVolume;
                }
            } catch { }
            return 100;
        }

        getVideoVolume() {
            if (this.videoVolume != null) {
                return this.videoVolume;
            }
            try {
                if (window.VideoTogetherStorage.VideoTogetherTabStorage.VideoVolume != null) {
                    return window.VideoTogetherStorage.VideoTogetherTabStorage.VideoVolume;
                }
            } catch { }
            return 100;
        }

        async ScheduledTask(scheduled = false) {
            if (scheduled && this.lastScheduledTaskTs + 2 > Date.now() / 1000) {
                return;
            }
            this.lastScheduledTaskTs = Date.now() / 1000;

            try {
                if (this.isMain) {
                    if (windowPannel.videoVolume.value != this.getVideoVolume()) {
                        windowPannel.videoVolume.value = this.getVideoVolume()
                        windowPannel.videoVolume.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    if (windowPannel.callVolumeSlider.value != this.getVoiceVolume()) {
                        windowPannel.callVolumeSlider.value = this.getVoiceVolume();
                        windowPannel.callVolumeSlider.dispatchEvent(new Event('input', { bubbles: true }));
                    }

                    if (this.videoVolume != null) {
                        sendMessageToTop(MessageType.ChangeVideoVolume, { volume: this.getVideoVolume() / 100 });
                    }
                    [...select('#peer').querySelectorAll("*")].forEach(e => {
                        e.volume = this.getVoiceVolume() / 100;
                    });
                }
            } catch { }
            try {
                await this.ForEachVideo(video => {
                    if (video.VideoTogetherVideoId == undefined) {
                        video.VideoTogetherVideoId = generateUUID();
                    }
                    if (video instanceof VideoWrapper || video.VideoTogetherChoosed == true) {
                        // ad hoc
                        sendMessageToTop(MessageType.ReportVideo, new VideoModel(video.VideoTogetherVideoId, video.duration, 0, Date.now() / 1000, 1));
                    } else {
                        sendMessageToTop(MessageType.ReportVideo, new VideoModel(video.VideoTogetherVideoId, video.duration, 0, Date.now() / 1000));
                    }
                })
                this.videoMap.forEach((video, id, map) => {
                    if (video.refreshTime + VIDEO_EXPIRED_SECOND < Date.now() / 1000) {
                        map.delete(id);
                    }
                })
            } catch { };


            if (this.role != this.RoleEnum.Null) {
                if (this.isIos == null) {
                    this.isIos = await isAudioVolumeRO();
                }
                WS.connect();
                this.ctxWsIsOpen = WS.isOpen();
                if (!getEnableTextMessage()) {
                    windowPannel.setTxtMsgInterface(4);
                } else if (this.ctxWsIsOpen) {
                    windowPannel.setTxtMsgInterface(1);
                } else {
                    windowPannel.setTxtMsgInterface(2);
                }
                try {
                    if (this.isMain && window.VideoTogetherStorage.OpenAllLinksInSelf != false && !this.allLinksTargetModified) {
                        this.allLinksTargetModified = true;
                        this.openAllLinksInSelf();
                    }
                } catch { }
                try {
                    if (this.minTrip == 1e9 || !this.httpSucc) {
                        this.SyncTimeWithServer(this.video_together_main_host);
                        setTimeout(() => {
                            if (this.minTrip == 1e9 || !this.httpSucc) {
                                getApiHostChina().then(host => {
                                    this.SyncTimeWithServer(host);
                                });
                            }
                        }, 3000);
                    } else {
                        // TODO
                        // if (this.video_together_host == this.video_together_backup_host) {
                        //     this.SyncTimeWithServer(this.video_together_main_host);
                        // }
                    }
                } catch { };
            }

            try {
                switch (this.role) {
                    case this.RoleEnum.Null:
                        return;
                    case this.RoleEnum.Master: {
                        if (window.VideoTogetherStorage != undefined && window.VideoTogetherStorage.VideoTogetherTabStorageEnabled) {
                            let state = this.GetRoomState("");
                            sendMessageToTop(MessageType.SetTabStorage, state);
                        }
                        this.SaveStateToSessionStorageWhenSameOrigin("");
                        let video = this.GetVideoDom();
                        if (video == undefined) {
                            await this.UpdateRoom(this.roomName,
                                this.password,
                                this.linkWithoutState(window.location),
                                1,
                                0,
                                true,
                                1e9,
                                this.getLocalTimestamp());
                            throw new Error("No video in this page");
                        } else {
                            sendMessageToTop(MessageType.SyncMasterVideo, {
                                waitForLoadding: this.waitForLoadding,
                                video: video,
                                password: this.password,
                                roomName: this.roomName,
                                link: this.linkWithoutState(window.location)
                            });
                        }
                        break;
                    }
                    case this.RoleEnum.Member: {
                        let room = await this.GetRoom(this.roomName, this.password);
                        sendMessageToTop(MessageType.RoomDataNotification, room);
                        this.duration = room["duration"];
                        let newUrl = room["url"];
                        if (isEasyShareMember()) {
                            if (isEmpty(room['m3u8Url'])) {
                                throw new Error("Can't sync this video");
                            } else {
                                let _url = new URL(window.location);
                                _url.hash = room['m3u8Url'];
                                newUrl = _url.href;
                                window.VideoTogetherEasyShareUrl = room['url'];
                                window.VideoTogetherEasyShareTitle = room['videoTitle'];
                            }
                        }
                        if (newUrl != this.url && (window.VideoTogetherStorage == undefined || !window.VideoTogetherStorage.DisableRedirectJoin)) {
                            if (window.VideoTogetherStorage != undefined && window.VideoTogetherStorage.VideoTogetherTabStorageEnabled) {
                                let state = this.GetRoomState(newUrl);
                                sendMessageToTop(MessageType.SetTabStorage, state);
                                const jumpTimer = setInterval(() => {
                                    try {
                                        // 目标页可能还没拿到 tab 级存储，取不到就等下一拍
                                        const tabStorage = window.VideoTogetherStorage && window.VideoTogetherStorage.VideoTogetherTabStorage;
                                        if (!tabStorage || tabStorage.VideoTogetherUrl != newUrl) return;
                                        clearInterval(jumpTimer);
                                        try {
                                            if (isWeb()) {
                                                if (!this._jumping && window.location.origin != (new URL(newUrl).origin)) {
                                                    this._jumping = true;
                                                    alert("Please join again after jump");
                                                }
                                            }
                                        } catch { };
                                        this.SetTabStorageSuccessCallback = () => {
                                            sendMessageToTop(MessageType.JumpToNewPage, { url: newUrl });
                                            this.SetTabStorageSuccessCallback = () => { };
                                        }
                                    } catch { }
                                }, 200);
                            } else {
                                if (this.SaveStateToSessionStorageWhenSameOrigin(newUrl)) {
                                    sendMessageToTop(MessageType.JumpToNewPage, { url: newUrl });
                                } else {
                                    sendMessageToTop(MessageType.JumpToNewPage, { url: this.linkWithMemberState(newUrl).toString() });
                                }
                            }
                        } else {
                            let state = this.GetRoomState("");
                            sendMessageToTop(MessageType.SetTabStorage, state);
                        }
                        if (this.PlayAdNow()) {
                            throw new Error("Playing AD");
                        }
                        let video = this.GetVideoDom();
                        if (video == undefined) {
                            throw new Error("No video in this page");
                        } else {
                            sendMessageToTop(MessageType.SyncMemberVideo, { video: this.GetVideoDom(), roomName: this.roomName, password: this.password, room: room })
                        }
                        break;
                    }
                }
            } catch (e) {
                this.UpdateStatusText(e, "red");
            }
        }

        PlayAdNow() {
            try {
                // iqiyi
                if (window.location.hostname.endsWith('iqiyi.com')) {
                    let cdTimes = document.querySelectorAll('.cd-time');
                    for (let i = 0; i < cdTimes.length; i++) {
                        if (cdTimes[i].offsetParent != null) {
                            return true;
                        }
                    }
                }
            } catch { }
            try {
                if (window.location.hostname.endsWith('v.qq.com')) {
                    let adCtrls = document.querySelectorAll('.txp_ad_control:not(.txp_none)');
                    for (let i = 0; i < adCtrls.length; i++) {
                        if (adCtrls[i].getAttribute('data-role') == 'creative-player-video-ad-control') {
                            return true;
                        }
                    }
                }
            } catch { }
            try {
                if (window.location.hostname.endsWith('youku.com')) {
                    if (document.querySelector('.advertise-layer').querySelector('div')) {
                        return true;
                    }
                }
            } catch { }
            return false;
        }

        GetVideoDom() {
            let highPriorityVideo = undefined;
            this.videoMap.forEach(video => {
                if (video.priority > 0) {
                    highPriorityVideo = video;
                }
            })
            if (highPriorityVideo != undefined) {
                return highPriorityVideo;
            }
            if (this.role == this.RoleEnum.Master &&
                this.activatedVideo != undefined &&
                this.videoMap.get(this.activatedVideo.id) != undefined &&
                this.videoMap.get(this.activatedVideo.id).refreshTime + VIDEO_EXPIRED_SECOND >= Date.now() / 1000) {
                // do we need use this rule for member role? when multi closest videos?
                // return this.activatedVideo;
            }

            // get the longest video for master
            const _duration = this.duration == undefined ? 1e9 : this.duration;
            let closest = 1e10;
            let closestVideo = undefined;
            const videoDurationList = [];
            this.videoMap.forEach((video, id) => {
                try {
                    if (!isFinite(video.duration)) {
                        return;
                    }
                    videoDurationList.push(video.duration);
                    if (closestVideo == undefined) {
                        closestVideo = video;
                    }
                    if (Math.abs(video.duration - _duration) < closest) {
                        closest = Math.abs(video.duration - _duration);
                        closestVideo = video;
                    }
                } catch (e) { console.error(e); }
            });
            // collect this for debug
            this.videoDurationList = videoDurationList;
            return closestVideo;
        }

        async SyncMasterVideo(data, videoDom) {
            try {
                if (this.isMain) {
                    useMobileStyle(videoDom);
                }
            } catch { }

            if (skipIntroLen() > 0 && videoDom.currentTime < skipIntroLen()) {
                videoDom.currentTime = skipIntroLen();
            }
            if (data.waitForLoadding) {
                if (!videoDom.paused) {
                    videoDom.pause();
                    this.playAfterLoadding = true;
                }
            } else {
                if (this.playAfterLoadding) {
                    videoDom.play();
                }
                this.playAfterLoadding = false;
            }
            let paused = videoDom.paused;
            if (this.playAfterLoadding) {
                // some sites do not load video when paused
                paused = false;
            } else {
                if (!isVideoLoadded(videoDom)) {
                    paused = true;
                }
            }
            let m3u8Url;
            let m3u8UrlType;
            try {
                let nativeSrc = videoDom.src;
                if (nativeSrc == "" || nativeSrc == undefined) {
                    nativeSrc = videoDom.querySelector('source').src;
                }

                nativeSrc = new URL(nativeSrc, window.location).href
                if (nativeSrc.startsWith('http')) {
                    m3u8Url = nativeSrc;
                }

                this.testM3u8OrVideoUrl(nativeSrc).then(r => {
                    if (r == 'm3u8' && this.hasCheckedM3u8Url[nativeSrc] != true) {
                        fetch(nativeSrc).then(r => r.text()).then(m3u8Content => {
                            if (isMasterM3u8(m3u8Content)) {
                                const mediaM3u8Url = getFirstMediaM3U8(m3u8Content, nativeSrc);
                                fetch(mediaM3u8Url).then(r => r.text()).then(() => {
                                    this.hasCheckedM3u8Url[nativeSrc] = true;
                                })
                            } else {
                                this.hasCheckedM3u8Url[nativeSrc] = true;
                            }
                        }
                        )
                    }
                })
                m3u8UrlType = this.m3u8UrlTestResult[nativeSrc]

            } catch { };
            sendMessageToTop(MessageType.UpdateRoomRequest, {
                name: data.roomName,
                password: data.password,
                url: data.link,
                playbackRate: videoDom.playbackRate,
                currentTime: videoDom.currentTime,
                paused: paused,
                duration: videoDom.duration,
                localTimestamp: this.getLocalTimestamp(),
                m3u8Url: m3u8Url,
                m3u8UrlType: m3u8UrlType
            })
        }

        linkWithoutState(link) {
            let url = new URL(link);
            url.searchParams.delete("VideoTogetherUrl");
            url.searchParams.delete("VideoTogetherRoomName");
            url.searchParams.delete("VideoTogetherRole");
            url.searchParams.delete("VideoTogetherPassword");
            url.searchParams.delete("VideoTogetherTimestamp");
            return url.toString();
        }

        GetRoomState(link) {
            if (inDownload) {
                return {};
            }
            if (this.role == this.RoleEnum.Null) {
                return {};
            }

            let voice = Voice.status;
            if (voice == VoiceStatus.CONNECTTING) {
                try {
                    voice = window.VideoTogetherStorage.VideoTogetherTabStorage.VideoTogetherVoice;
                } catch {
                    voice = VoiceStatus.STOP;
                }
            }

            return {
                VideoTogetherUrl: link,
                VideoTogetherRoomName: this.roomName,
                VideoTogetherPassword: this.password,
                VideoTogetherRole: this.role,
                VideoTogetherTimestamp: Date.now() / 1000,
                VideoTogetherVoice: voice,
                VideoVolume: this.getVideoVolume(),
                VoiceVolume: this.getVoiceVolume()
            }
        }

        SaveStateToSessionStorageWhenSameOrigin(link) {
            if (inDownload) {
                return false;
            }
            try {
                let sameOrigin = false;
                if (link != "") {
                    let url = new URL(link);
                    let currentUrl = new URL(window.location);
                    sameOrigin = (url.origin == currentUrl.origin);
                }

                if (link == "" || sameOrigin) {
                    window.sessionStorage.setItem("VideoTogetherUrl", link);
                    window.sessionStorage.setItem("VideoTogetherRoomName", this.roomName);
                    window.sessionStorage.setItem("VideoTogetherPassword", this.password);
                    window.sessionStorage.setItem("VideoTogetherRole", this.role);
                    window.sessionStorage.setItem("VideoTogetherTimestamp", Date.now() / 1000);
                    return sameOrigin;
                } else {
                    return false;
                }
            } catch (e) { console.error(e); }
        }

        linkWithMemberState(link, newRole = undefined, expire = true) {
            let url = new URL(link);
            let tmpSearch = url.search;
            url.search = "";
            url.searchParams.set("VideoTogetherUrl", link);
            url.searchParams.set("VideoTogetherRoomName", this.roomName);
            url.searchParams.set("VideoTogetherPassword", this.password);
            url.searchParams.set("VideoTogetherRole", newRole ? newRole : this.role);
            url.searchParams.set("VideoTogetherTimestamp", expire ? Date.now() / 1000 : 1e10);
            let urlStr = url.toString();
            if (tmpSearch.length > 1) {
                urlStr = urlStr + "&" + tmpSearch.slice(1);
            }
            return new URL(urlStr);
        }

        CalculateRealCurrent(data) {
            let playbackRate = parseFloat(data["playbackRate"]);
            return data["currentTime"] + (this.getLocalTimestamp() - data["lastUpdateClientTime"]) * (isNaN(playbackRate) ? 1 : playbackRate);
        }

        GetDisplayTimeText() {
            let date = new Date();
            return date.getHours() + ":" + date.getMinutes() + ":" + date.getSeconds();
        }

        async SyncMemberVideo(data, videoDom) {
            try {
                if (this.isMain) {
                    useMobileStyle(videoDom);
                }
            } catch { }
            if (this.lastSyncMemberVideo + 1 > Date.now() / 1000) {
                return;
            }
            this.lastSyncMemberVideo = Date.now() / 1000;

            let room = data.room;
            sendMessageToTop(MessageType.GetRoomData, room);

            // useless
            this.duration = room["duration"];
            // useless
            if (videoDom == undefined) {
                throw new Error("没有视频");
            }

            const waitForLoadding = room['waitForLoadding'];
            let paused = room['paused'];
            if (waitForLoadding && !paused && !Var.isThisMemberLoading) {
                paused = true;
            }
            let isLoading = (Math.abs(this.memberLastSeek - videoDom.currentTime) < 0.01);
            this.memberLastSeek = -1;
            if (paused == false) {
                videoDom.videoTogetherPaused = false;
                if (Math.abs(videoDom.currentTime - this.CalculateRealCurrent(room)) > 1) {
                    videoDom.currentTime = this.CalculateRealCurrent(room);
                }
                // play fail will return so here is safe
                this.memberLastSeek = videoDom.currentTime;
            } else {
                videoDom.videoTogetherPaused = true;
                if (Math.abs(videoDom.currentTime - room["currentTime"]) > 0.1) {
                    videoDom.currentTime = room["currentTime"];
                }
            }
            if (videoDom.paused != paused) {
                if (paused) {
                    console.info("pause");
                    videoDom.pause();
                } else {
                    try {
                        console.info("play");
                        {
                            // check if the video is ready
                            if (window.location.hostname.endsWith('aliyundrive.com')) {
                                if (videoDom.readyState == 0) {
                                    throw new Error("Need to play manually");
                                }
                            }
                        }
                        await videoDom.play();
                        if (videoDom.paused) {
                            throw new Error("Need to play manually");
                        }
                    } catch (e) {
                        throw new Error("Need to play manually");
                    }
                }
            }
            if (videoDom.playbackRate != room["playbackRate"]) {
                try {
                    videoDom.playbackRate = parseFloat(room["playbackRate"]);
                } catch (e) { }
            }
            if (isNaN(videoDom.duration)) {
                throw new Error("Need to play manually");
            }
            sendMessageToTop(MessageType.UpdateStatusText, { text: "Sync " + this.GetDisplayTimeText(), color: "green" });

            setTimeout(() => {
                try {
                    if (Math.abs(room["duration"] - videoDom.duration) < 0.5) {
                        isLoading = isLoading && !isVideoLoadded(videoDom)
                    } else {
                        isLoading = false;
                    }
                } catch { isLoading = false };
                Var.isThisMemberLoading = isLoading;
                // make the member count update slow
                sendMessageToTop(MessageType.UpdateMemberStatus, { isLoadding: isLoading });
            }, 1);
        }

        async CheckResponse(response) {
            if (response.status != 200) {
                throw new Error("http code: " + response.status);
            } else {
                let data = await response.json();
                if ("errorMessage" in data) {
                    throw new Error(data["errorMessage"]);
                }
                return data;
            }
        }

        async CreateRoom(name, password) {
            if (name == "") {
                popupError("Please input room name")
                return;
            }
            try {
                this.tempUser = generateTempUserId();
                let url = this.linkWithoutState(window.location);
                let data = this.RunWithRetry(async () => await this.UpdateRoom(name, password, url, 1, 0, true, 0, this.getLocalTimestamp()), 2);
                this.setRole(this.RoleEnum.Master);
                this.roomName = name;
                this.password = password;
                window.videoTogetherFlyPannel.InRoom();
            } catch (e) { this.UpdateStatusText(e, "red") }
        }

        setWaitForLoadding(b) {
            let enabled = true;
            try { enabled = (window.VideoTogetherStorage.WaitForLoadding != false) } catch { }
            this.waitForLoadding = enabled && b;
        }

        async UpdateRoom(name, password, url, playbackRate, currentTime, paused, duration, localTimestamp, m3u8Url = "") {
            m3u8Url = emptyStrIfUdf(m3u8Url);
            try {
                if (window.location.pathname == "/page") {
                    let url = new URL(atob(new URL(window.location).searchParams.get("url")));
                    window.location = url;
                }
            } catch { }
            WS.updateRoom(name, password, url, playbackRate, currentTime, paused, duration, localTimestamp, m3u8Url);
            let WSRoom = WS.getRoom();
            if (WSRoom != null) {
                this.setWaitForLoadding(WSRoom['waitForLoadding']);
                sendMessageToTop(MessageType.RoomDataNotification, WSRoom);
                return WSRoom;
            }
            let apiUrl = new URL(this.video_together_host + "/room/update");
            apiUrl.searchParams.set("name", name);
            apiUrl.searchParams.set("password", password);
            apiUrl.searchParams.set("playbackRate", playbackRate);
            apiUrl.searchParams.set("currentTime", currentTime);
            apiUrl.searchParams.set("paused", paused);
            apiUrl.searchParams.set("url", url);
            apiUrl.searchParams.set("lastUpdateClientTime", localTimestamp);
            apiUrl.searchParams.set("duration", duration);
            apiUrl.searchParams.set("tempUser", this.tempUser);
            apiUrl.searchParams.set("protected", isRoomProtected());
            apiUrl.searchParams.set("videoTitle", this.isMain ? document.title : this.videoTitle);
            apiUrl.searchParams.set("m3u8Url", emptyStrIfUdf(m3u8Url));
            let startTime = Date.now() / 1000;
            let response = await this.Fetch(apiUrl);
            let endTime = Date.now() / 1000;
            let data = await this.CheckResponse(response);
            sendMessageToTop(MessageType.RoomDataNotification, data);
            this.UpdateTimestampIfneeded(data["timestamp"], startTime, endTime);
            return data;
        }

        async UpdateTimestampIfneeded(serverTimestamp, startTime, endTime) {
            if (typeof serverTimestamp == 'number' && typeof startTime == 'number' && typeof endTime == 'number') {
                if (endTime - startTime < this.minTrip) {
                    this.timeOffset = serverTimestamp - (startTime + endTime) / 2;
                    this.minTrip = endTime - startTime;
                }
            }
        }

        async GetRoom(name, password) {
            WS.joinRoom(name, password);
            let WSRoom = WS.getRoom();
            if (WSRoom != null) {
                // TODO updatetimestamp
                return WSRoom;
            }
            let url = new URL(this.video_together_host + "/room/get");
            url.searchParams.set("name", name);
            url.searchParams.set("tempUser", this.tempUser);
            url.searchParams.set("password", password);
            let startTime = Date.now() / 1000;
            let response = await this.Fetch(url);
            let endTime = Date.now() / 1000;
            let data = await this.CheckResponse(response);
            this.UpdateTimestampIfneeded(data["timestamp"], startTime, endTime);
            return data;
        }

        EnableDraggable() {
            if (!window.videoTogetherFlyPannel) return;

            function filter(e) {
                let target = undefined;
                if (window.videoTogetherFlyPannel.videoTogetherHeader.contains(e.target)) {
                    target = window.videoTogetherFlyPannel.videoTogetherFlyPannel;
                } else {
                    return;
                }


                target.videoTogetherMoving = true;

                // 面板平时靠 bottom/right 定位。如果直接写 top 而 bottom 还在，固定定位元素会同时受
                // top 和 bottom 约束——登录态高度是 auto，于是纵向拖动会把面板"拉长"而不是平移。
                // 所以先把 bottom/right 折算成 top/left，之后只用 top/left 定位。
                if (target.style.bottom !== "auto" || target.style.right !== "auto") {
                    const startRect = target.getBoundingClientRect();
                    target.style.top = startRect.top + "px";
                    target.style.left = startRect.left + "px";
                    target.style.bottom = "auto";
                    target.style.right = "auto";
                }

                if (e.clientX) {
                    target.oldX = e.clientX;
                    target.oldY = e.clientY;
                } else {
                    target.oldX = e.touches[0].clientX;
                    target.oldY = e.touches[0].clientY;
                }

                target.oldLeft = window.getComputedStyle(target).getPropertyValue('left').split('px')[0] * 1;
                target.oldTop = window.getComputedStyle(target).getPropertyValue('top').split('px')[0] * 1;

                document.onmousemove = dr;
                document.ontouchmove = dr;
                document.onpointermove = dr;

                function dr(event) {

                    if (!target.videoTogetherMoving) {
                        return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.clientX) {
                        target.distX = event.clientX - target.oldX;
                        target.distY = event.clientY - target.oldY;
                    } else {
                        target.distX = event.touches[0].clientX - target.oldX;
                        target.distY = event.touches[0].clientY - target.oldY;
                    }

                    target.style.left = Math.min(document.documentElement.clientWidth - target.clientWidth, Math.max(0, target.oldLeft + target.distX)) + "px";
                    target.style.top = Math.min(document.documentElement.clientHeight - target.clientHeight, Math.max(0, target.oldTop + target.distY)) + "px";
                }

                // 这段监听原来写在 dr() 里，每次 mousemove 都 addEventListener 一次，一次拖动能叠出上百个；
                // 改成每个面板只绑一次（窗口尺寸变了把面板重新钳回可视区）
                if (!target.vtResizeBound) {
                    target.vtResizeBound = true;
                    window.addEventListener('resize', function (event) {
                        const curLeft = window.getComputedStyle(target).getPropertyValue('left').split('px')[0] * 1;
                        const curTop = window.getComputedStyle(target).getPropertyValue('top').split('px')[0] * 1;
                        target.style.left = Math.min(document.documentElement.clientWidth - target.clientWidth, Math.max(0, curLeft)) + "px";
                        target.style.top = Math.min(document.documentElement.clientHeight - target.clientHeight, Math.max(0, curTop)) + "px";
                    });
                }

                function endDrag() {
                    target.videoTogetherMoving = false;
                }
                target.onmouseup = endDrag;
                target.ontouchend = endDrag;
                target.onpointerup = endDrag;
            }
            window.videoTogetherFlyPannel.videoTogetherHeader.onmousedown = filter;
            window.videoTogetherFlyPannel.videoTogetherHeader.ontouchstart = filter;
            window.videoTogetherFlyPannel.videoTogetherHeader.onpointerdown = filter;
        }
    }

    try {
        if (window.location.hostname == 'yiyan.baidu.com' || window.location.hostname.endsWith('cloudflare.com')) {
            GetNativeFunction();
            window.Element.prototype.attachShadow = Global.NativeAttachShadow;
        }
    } catch { }

    // TODO merge Pannel and Extension class
    if (window.videoTogetherFlyPannel === undefined) {
        window.videoTogetherFlyPannel = null;
        try {
            var windowPannel = new VideoTogetherFlyPannel();
            window.videoTogetherFlyPannel = windowPannel;
        } catch (e) { console.error(e) }
    }
    if (window.videoTogetherExtension === undefined) {
        window.videoTogetherExtension = null;
        var extension = new VideoTogetherExtension();
        window.videoTogetherExtension = extension;
        sendMessageToSelf(MessageType.ExtensionInitSuccess, {})
        // 此时 message 监听已注册，向 glue 要一次存储快照；否则首推若早于监听注册就丢了，昵称会停在「匿名用户」
        sendMessageToTop(MessageType.RequestStorage, {});
        // 第一次索取可能赶上扩展刚唤醒/存储读取慢，没拿到就再要几次
        let storagePullTries = 0;
        const storagePullTimer = setInterval(() => {
            if (window.VideoTogetherStorage != undefined || storagePullTries >= 5) {
                clearInterval(storagePullTimer);
                return;
            }
            storagePullTries++;
            sendMessageToTop(MessageType.RequestStorage, {});
        }, 300);
    }
    try {
        const loadingEl = document.querySelector("#videoTogetherLoading");
        if (loadingEl) loadingEl.remove();
    } catch { }
})()
