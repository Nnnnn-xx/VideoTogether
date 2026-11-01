// ==UserScript==
// @name         Video Together 一起看视频
// @namespace    https://videotogether.github.io/
// @version      1793524417
// @description  Watch video together 一起看视频
// @author       maggch@outlook.com
// @match        *://*/*
// @icon         https://videotogether.github.io/icon/favicon-32x32.png
// @grant        GM.xmlHttpRequest
// @grant        GM_addElement
// @grant        GM.setValue
// @grant        GM.getValue
// @grant        GM.getTab
// @grant        GM.saveTab
// @connect      2gether.video
// @connect      api.2gether.video
// @connect      api.begin0114.wiki
// @connect      api.panghair.com
// @connect      vt.panghair.com
// @connect      raw.githubusercontent.com
// @connect      fastly.jsdelivr.net
// @connect      videotogether.oss-cn-hangzhou.aliyuncs.com
// ==/UserScript==

(async function () {
    if (['challenges.cloudflare.com'].indexOf(window.location.hostname) != -1) {
        return;
    }
    let isDevelopment = false;

    if (document instanceof XMLDocument) {
        return;
    }

    let version = '1793524417'
    let type = 'userscript_debug'
    function getBrowser() {
        switch (type) {
            case 'Safari':
                return browser;
            case 'Chrome':
            case 'Firefox':
                return chrome;
        }
    }
    let isExtension = (type == "Chrome" || type == "Safari" || type == "Firefox");
    let isWebsite = (type == "website" || type == "website_debug");
    let isUserscript = (type == "userscript");
    let websiteGM = {};
    let extensionGM = {};
    // 扩展被重新加载/更新后，老页面里的 content script 会失去上下文，
    // 任何 chrome.* 调用都会抛 "Extension context invalidated"。这不是业务错误，
    // 吞掉即可，否则每次重载扩展，旧标签页控制台都会刷一串 unhandled rejection。
    function isContextInvalidated(e) {
        try {
            return !!(e && typeof e.message === "string" && e.message.indexOf("Extension context invalidated") !== -1);
        } catch {
            return false;
        }
    }

    function getGM() {
        if (type == "website" || type == "website_debug") {
            return websiteGM;
        }
        if (type == "Chrome" || type == "Safari" || type == "Firefox") {
            return extensionGM;
        }
        return GM;
    }
    // Expose getGM to window so vt.js can access it
    window.getGM = getGM;

    function getRealTableName(table) {
        return table.replace('-mini', '');
    }


    if (type == "website" || type == "website_debug") {

        getGM().setValue = async (key, value) => {
            return localStorage.setItem(key, JSON.stringify(value));
        }

        getGM().getValue = async (key) => {
            return JSON.parse(localStorage.getItem(key));
        }

        getGM().removeValues = async (keyList) => {
            for (let i = 0; i < keyList.length; i++) {
                localStorage.removeItem(keyList[i]);
            }
        }

        getGM().getTab = async () => {
            let tab = sessionStorage.getItem('VideoTogetherTab');
            return tab == null ? {} : JSON.parse(tab);
        }

        getGM().saveTab = async (tab) => {
            return sessionStorage.setItem('VideoTogetherTab', JSON.stringify(tab));
        }

        getGM().xmlHttpRequest = async (props) => {
            try {
                fetch(props.url, {
                    method: props.method,
                    body: props.method == "GET" ? undefined : JSON.stringify(props.data)
                })
                    .then(r => r.text())
                    .then(text => props.onload({ responseText: text }))
                    .catch(e => props.onerror(e));
            } catch (e) {
                props.onerror(e);
            }
        }
    }
    if (type == "Chrome" || type == "Safari" || type == "Firefox") {
        getGM().setValue = async (key, value) => {
            try {
            return await new Promise((resolve, reject) => {
                try {
                    let item = {};
                    item[key] = value;
                    getBrowser().storage.local.set(item, function () {
                        resolve();
                    });
                } catch (e) {
                    if (isContextInvalidated(e)) { resolve(undefined); return; }
                    reject(e);
                }
            })
            } catch (e) {
                if (isContextInvalidated(e)) return undefined;
                throw e;
            }
        }
        getGM().getValue = async (key) => {
            try {
            return await new Promise((resolve, reject) => {
                try {
                    getBrowser().storage.local.get([key], function (result) {
                        resolve(result[key]);
                    });
                } catch (e) {
                    if (isContextInvalidated(e)) { resolve(undefined); return; }
                    reject(e);
                }

            })
            } catch (e) {
                if (isContextInvalidated(e)) return undefined;
                throw e;
            }
        }
        getGM().removeValues = async (keyList) => {
            try {
                return await new Promise((resolve, reject) => {
                    try {
                        getBrowser().storage.local.remove(keyList, function () {
                            resolve();
                        });
                    } catch (e) {
                        if (isContextInvalidated(e)) { resolve(undefined); return; }
                        reject(e);
                    }
                })
            } catch (e) {
                if (isContextInvalidated(e)) return undefined;
                throw e;
            }
        }

        getGM().getTab = async () => {
            return await new Promise((resolve, reject) => {
                try {
                    getBrowser().runtime.sendMessage(JSON.stringify({ type: 1 }), function (response) {
                        resolve(response);
                    })
                } catch (e) {
                    if (isContextInvalidated(e)) { resolve(undefined); return; }
                    reject(e);
                }

            })
        }
        getGM().saveTab = async (tab) => {
            return await new Promise((resolve, reject) => {
                try {
                    getBrowser().runtime.sendMessage(JSON.stringify({ type: 2, tab: tab }), function (response) {
                        resolve(response);
                    })
                } catch (e) {
                    if (isContextInvalidated(e)) { resolve(undefined); return; }
                    reject(e);
                }
            })
        }
        getGM().xmlHttpRequest = async (props) => {
            try {
                getBrowser().runtime.sendMessage(JSON.stringify({ type: 3, props: props }), function (response) {
                    if (response.error != undefined) {
                        throw response.error;
                    }
                    props.onload(response);
                })
            } catch (e) {
                props.onerror(e);
            }
        }
    }

    if (isExtension) {
        let vtEnabled = await getGM().getValue('vtEnabled');
        if (vtEnabled === false) {
            getBrowser().runtime.sendMessage(JSON.stringify({ type: 4, enabled: false }));
            return;
        } else {
            getBrowser().runtime.sendMessage(JSON.stringify({ type: 4, enabled: true }));
        }
    }


    const languages = ['en-us', 'zh-cn', 'ja-jp'];
    let language = 'en-us';
    let settingLanguage = undefined;
    try {
        settingLanguage = await getGM().getValue("DisplayLanguage");
    } catch (e) { };

    if (typeof settingLanguage != 'string') {
        settingLanguage = navigator.language;
    }
    if (typeof settingLanguage == 'string') {
        settingLanguage = settingLanguage.toLowerCase();
        if (languages.includes(settingLanguage)) {
            language = settingLanguage;
        } else {
            const settingLanguagePrefix = settingLanguage.split('-')[0];
            for (let i = 0; i < languages.length; i++) {
                const languagePrefix = languages[i].split('-')[0];
                if (settingLanguagePrefix === languagePrefix) {
                    language = languages[i];
                    break;
                }
            }
        }
    }

    async function AppendKey(key) {
        let keysStr = await getGM().getValue("VideoTogetherKeys");
        let keys = new Set(JSON.parse(keysStr));
        keys.add(key);
        await getGM().setValue("VideoTogetherKeys", JSON.stringify(Array.from(keys)));
    }

    // 键只在登记表里才允许删：登记表是 glue 自己的索引，删漏了会在下一次全量重推时复活
    async function RemoveKeys(keyList) {
        let keysStr = await getGM().getValue("VideoTogetherKeys");
        let registered;
        try {
            registered = new Set(JSON.parse(keysStr));
        } catch (e) {
            registered = new Set();
        }
        let removed = [];
        for (let i = 0; i < keyList.length; i++) {
            if (registered.has(keyList[i])) {
                registered.delete(keyList[i]);
                removed.push(keyList[i]);
            }
        }
        if (removed.length === 0) {
            return;
        }
        await getGM().removeValues(removed);
        await getGM().setValue("VideoTogetherKeys", JSON.stringify(Array.from(registered)));
        for (let i = 0; i < removed.length; i++) {
            PostSingleStorageKey(removed[i], undefined);
        }
    }

    async function GetKeys() {
        let keysStr = await getGM().getValue("VideoTogetherKeys");
        try {
            let keys = new Set(JSON.parse(keysStr));
            return Array.from(keys);
        } catch (e) {
            await getGM().setValue("VideoTogetherKeys", "[]");
            return [];
        }
    }

    function InsertInlineScript(content) {
        try {
            let inlineScript = document.createElement("script");
            inlineScript.textContent = content;
            document.head.appendChild(inlineScript);
        } catch { }
        try {
            if (isUserscript) {
                GM_addElement('script', {
                    textContent: content,
                    type: 'text/javascript'
                });
            }
        } catch { }
        try {
            if (isWebsite) {
                eval(content);
            }
        } catch { }
    }

    function InsertInlineJs(url) {
        try {
            getGM().xmlHttpRequest({
                method: "GET",
                url: url,
                onload: function (response) {
                    InsertInlineScript(response.responseText);
                }
            })
        } catch (e) { };
    }

    async function SetTabStorage(data) {
        try {
            let tabObj = await getGM().getTab();
            tabObj.VideoTogetherTabStorage = data;
            await getGM().saveTab(tabObj);
            window.postMessage({
                source: "VideoTogether",
                type: 19,
                data: tabObj.VideoTogetherTabStorage
            })
        } catch (e) { };
    }

    if (window.VideoTogetherLoading) {
        return;
    }
    window.VideoTogetherLoading = true;
    let ExtensionInitSuccess = false;

    let isTrustPageCache = undefined;
    function isTrustPage() {
        if (isDevelopment) {
            return true;
        }
        if (window.location.protocol != 'https:') {
            return false
        }

        if (isTrustPageCache == undefined) {
            const domains = [
                '2gether.video', 'videotogether.github.io'
            ];

            const hostname = window.location.hostname;
            isTrustPageCache = domains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
        }
        return isTrustPageCache;
    }
    const indexedDbWriteHistory = {}
    function needTrustPage() {
        if (!isTrustPage()) {
            throw "not trust page"
        }
    }

    window.addEventListener("message", async e => {
        if (e.data.source == "VideoTogether") {
            switch (e.data.type) {
                case 13: {
                    let url = new URL(e.data.data.url);
                    if (!url.hostname.endsWith("2gether.video")
                        && !url.hostname.endsWith("begin0114.wiki")
                        && !url.hostname.endsWith("panghair.com")
                        && !url.hostname.endsWith("videotogether.github.io")
                        && !url.hostname.endsWith("aliyuncs.com")) {
                        console.error("permission error", e.data);
                        return;
                    }
                    getGM().xmlHttpRequest({
                        method: e.data.data.method,
                        url: e.data.data.url,
                        data: e.data.data.data,
                        onload: function (response) {
                            let data = null;
                            try {
                                data = JSON.parse(response.responseText);
                            } catch (e) { };
                            window.postMessage({
                                source: "VideoTogether",
                                type: 14,
                                data: {
                                    id: e.data.data.id,
                                    data: data,
                                    text: response.responseText
                                }
                            })
                        },
                        onerror: function (error) {
                            window.postMessage({
                                source: "VideoTogether",
                                type: 14,
                                data: {
                                    id: e.data.data.id,
                                    error: error,
                                }
                            })
                        }
                    })
                    break;
                }
                case 15: {
                    if (window.location.hostname.endsWith("videotogether.github.io")
                        || window.location.hostname.endsWith("2gether.video")
                        || e.data.data.key.startsWith("Public")
                        || isWebsite
                        || isDevelopment) {
                        getGM().setValue(e.data.data.key, e.data.data.value)
                        AppendKey(e.data.data.key);
                        PostSingleStorageKey(e.data.data.key, e.data.data.value);
                        break;
                    } else {
                        console.error("permission error", e.data);
                    }
                    break;
                }
                case 17: {
                    ExtensionInitSuccess = true;
                    break;
                }
                case 18: {
                    await SetTabStorage(e.data.data);
                    break;
                }
                case 25: {
                    // 页面起来后主动索取存储：此刻它的 message 监听已经就绪，不会再丢
                    PostStorage();
                    break;
                }
                case 34: {
                    // 页面要求回收一批废弃的存储键（聊天分片压缩时腾空的槽），只放行本扩展的聊天命名空间
                    const askedKeys = (e.data.data && Array.isArray(e.data.data.keys)) ? e.data.data.keys : [];
                    const removableKeys = askedKeys.filter(k => typeof k === "string" && k.indexOf("PublicChatHistory") === 0);
                    if (removableKeys.length !== askedKeys.length) {
                        console.error("permission error", e.data);
                        break;
                    }
                    try {
                        await RemoveKeys(removableKeys);
                    } catch (err) { }
                    break;
                }
                case 2001: {
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data), response => {
                        const realTableName = getRealTableName(e.data.data.table)
                        if (indexedDbWriteHistory[realTableName] == undefined) {
                            indexedDbWriteHistory[realTableName] = {};
                        }
                        indexedDbWriteHistory[realTableName][e.data.data.key] = true;
                        window.postMessage({
                            source: "VideoTogether",
                            type: 2003,
                            data: {
                                id: e.data.data.id,
                                table: e.data.data.table,
                                key: e.data.data.key,
                                error: response.error
                            }
                        })
                    })
                    break;
                }
                case 2002: {
                    try {
                        const realTableName = getRealTableName(e.data.data.table)
                        if (!indexedDbWriteHistory[realTableName][e.data.data.key]) {
                            needTrustPage();
                        }
                    } catch {
                        needTrustPage();
                    }
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data), response => {
                        window.postMessage({
                            source: "VideoTogether",
                            type: 2004,
                            data: {
                                id: e.data.data.id,
                                table: e.data.data.table,
                                key: e.data.data.key,
                                data: response.data,
                                error: response.error
                            }
                        })
                    })
                    break;
                }
                case 2005: {
                    needTrustPage();
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data), response => {
                        window.postMessage({
                            source: "VideoTogether",
                            type: 2006,
                            data: {
                                id: e.data.data.id,
                                table: e.data.data.table,
                                regex: e.data.data.regex,
                                data: response.data,
                                error: response.error
                            }
                        })
                    })
                    break;
                }
                case 2007: {
                    needTrustPage();
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data), response => {
                        window.postMessage({
                            source: "VideoTogether",
                            type: 2008,
                            data: {
                                id: e.data.data.id,
                                table: e.data.data.table,
                                key: e.data.data.key,
                                error: response.error
                            }
                        })
                    })
                    break;
                }
                case 2009: {
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data), response => {
                        window.postMessage({
                            source: "VideoTogether",
                            type: 2010,
                            data: {
                                data: JSON.parse(response)
                            }
                        })
                    })
                    break;
                }
                case 3009: {
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data))
                    break;
                }
                case 3010: {
                    needTrustPage();
                    getBrowser().runtime.sendMessage(JSON.stringify(e.data), response => {
                        window.postMessage({
                            source: "VideoTogether",
                            type: 3011,
                            data: {
                                id: e.data.data.id,
                                error: response.error
                            }
                        })
                    })
                    break;
                }
            }
        }
    });

    let isMain = window.self == window.top;

    // 只推送单个 key 的增量消息：避免每次 setValue 后全量重发所有 key 与整段聊天历史
    function PostSingleStorageKey(key, value) {
        try {
            const data = {};
            data[key] = value;
            window.postMessage({
                source: "VideoTogether",
                type: 16,
                data: data
            }, "*");
        } catch { }
    }

    async function PostStorage() {
        try {
            let keys = await GetKeys();
            let data = {}
            for (let i = 0; i < keys.length; i++) {
                data[keys[i]] = await getGM().getValue(keys[i]);
                if (data[keys[i]] == 'true') {
                    data[keys[i]] = true;
                }
                if (data[keys[i]] == 'false') {
                    data[keys[i]] = false;
                }
            }
            data["UserscriptType"] = type;
            data["LoaddingVersion"] = version;
            data["VideoTogetherTabStorageEnabled"] = true;
            data['ExtensionLanguages'] = languages;
            try {
                data["VideoTogetherTabStorage"] = (await getGM().getTab()).VideoTogetherTabStorage;
            } catch (e) {
                data["VideoTogetherTabStorageEnabled"] = false;
            }
            window.postMessage({
                source: "VideoTogether",
                type: 16,
                data: data
            }, "*");
        } catch { }
    }

    // 写路径已经有增量推送（PostSingleStorageKey），这里只做兜底，不需要每秒轮询
    const STORAGE_SYNC_INTERVAL_MS = 30000;

    PostStorage();
    setInterval(() => {
        PostStorage();
    }, STORAGE_SYNC_INTERVAL_MS);

    function insertJs(url) {
        let script = document.createElement('script');
        script.type = 'text/javascript';
        script.src = url;
        (document.body || document.documentElement).appendChild(script);
    }

    let wrapper = document.createElement("div");
    wrapper.innerHTML = `<div id="videoTogetherLoading">
    <div id="videoTogetherLoadingwrap">
        <img style="display: inline;" src="data:image/png;base64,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">
        <a target="_blank" rel="noopener noreferrer" href="http://videotogether.github.io/guide/qa.html">loading ...</a>
    </div>
</div>

<style>
    :host {
        all: initial;
        color-scheme: dark;
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }

    /* 与主面板同一套深色玻璃质感 */
    #videoTogetherLoading {
        touch-action: none;
        display: flex;
        align-items: center;
        position: fixed;
        bottom: 15px;
        right: 15px;
        width: 250px;
        height: 52px;
        z-index: 2147483646;
        text-align: center;
        color: #312e81;
        background: rgba(255, 255, 255, 0.96);
        border: 1px solid rgba(30, 27, 75, 0.10);
        border-radius: 14px;
        box-shadow: 0 12px 32px rgba(30, 27, 75, 0.16), 0 2px 6px rgba(30, 27, 75, 0.08);
        backdrop-filter: blur(18px) saturate(140%);
        -webkit-backdrop-filter: blur(18px) saturate(140%);
    }

    #videoTogetherLoadingwrap {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        width: 100%;
        padding: 0 12px;
    }

    #videoTogetherLoadingwrap img {
        width: 18px;
        height: 18px;
        margin: 0;
        border-radius: 5px;
    }

    #videoTogetherLoadingwrap a {
        font-size: 13px;
        font-weight: 500;
        color: #565a75;
        text-decoration: none;
        letter-spacing: 0.01em;
        transition: color 0.18s ease;
    }

    #videoTogetherLoadingwrap a:hover {
        color: #312e81;
    }
</style>
`;
    (document.body || document.documentElement).appendChild(wrapper);
    let script = document.createElement('script');
    script.type = 'text/javascript';

    if (isExtension) {
        script.src = getBrowser().runtime.getURL(`vt.${language}.user.js`);
        // vt.js 的 message 监听是在模块末尾才注册的，而首次 PostStorage() 在本文件加载时就发出，
        // 消息会早于监听被丢掉，昵称只能等兜底轮询才刷新出来。脚本执行完补推一次即可对齐时序。
        script.onload = () => {
            PostStorage();
        };
        (document.body || document.documentElement).appendChild(script);
    }



    if (isWebsite || isUserscript) {
        /*//*/

const encodedChinaCdnA = 'aHR0cHM6Ly92aWRlb3RvZ2V0aGVyLm9zcy1jbi1oYW5nemhvdS5hbGl5dW5jcy5jb20='
const encodeFastlyJsdelivrCdn = 'aHR0cHM6Ly9mYXN0bHkuanNkZWxpdnIubmV0L2doL1ZpZGVvVG9nZXRoZXIvVmlkZW9Ub2dldGhlckBsYXRlc3Q='
function getCdnPath(encodedCdn, path) {
    const cdn = encodedCdn.startsWith('https') ? encodedCdn : atob(encodedCdn);
    return `${cdn}/${path}`;
}
async function getCdnConfig(encodedCdn) {
    return fetch(getCdnPath(encodedCdn, 'release/cdn-config.json')).then(r => r.json())
}
async function getChinaCdnB() {
    return getCdnConfig(encodedChinaCdnA).then(c => c.jsCdnHostChina)
}

let vtRefreshVersion = version + language;
try {
    let publicVtVersion = await getGM().getValue("PublicVtVersion")
    if (publicVtVersion != null) {
        vtRefreshVersion = vtRefreshVersion + String(publicVtVersion);
    }
} catch (e) { };
console.log(vtRefreshVersion)

setInterval(() => {
    if (isWebsite) {
        (function () {
            const iframes = document.getElementsByTagName('iframe');
            for (const iframe of iframes) {
                try {
                    if (iframe.contentWindow.VideoTogetherParentInject != true &&
                        window.location.origin === iframe.contentWindow.location.origin) {
                        console.log("inject to iframe");
                        const script = document.createElement('script');
                        script.src = getCdnPath(encodeFastlyJsdelivrCdn, "release/extension.website.user.js");
                        iframe.contentWindow.document.body.appendChild(script);
                        iframe.contentWindow.VideoTogetherParentInject = true;
                    }
                } catch (error) {
                }
            }
        })();
    }
}, 2000);


let cachedVt = null;
try {
    let vtType = isWebsite ? "website" : "user";
    let privateCachedVt = await getGM().getValue("PrivateCachedVt");
    let cachedVersion = null;
    try {
        cachedVersion = privateCachedVt['version'];
    } catch { };
    if (cachedVersion == vtRefreshVersion) {
        cachedVt = privateCachedVt['data'];
    } else {
        console.log("Refresh VT");
        fetch(getCdnPath(encodeFastlyJsdelivrCdn, `release/vt.${language}.${vtType}.js?vtRefreshVersion=${vtRefreshVersion}`))
            .then(r => r.text())
            .then(data => getGM().setValue('PrivateCachedVt', {
                'version': vtRefreshVersion,
                'data': data
            }))
            .catch(() => {
                getChinaCdnB().then(chinaCdnB => fetch(getCdnPath(chinaCdnB, `release/vt.${language}.${vtType}.js?vtRefreshVersion=${vtRefreshVersion}`)))
                    .then(r => r.text())
                    .then(data => getGM().setValue('PrivateCachedVt', {
                        'version': vtRefreshVersion,
                        'data': data
                    }))
            })
    }
} catch (e) { };

switch (type) {
    case "userscript":
        script.src = getCdnPath(encodeFastlyJsdelivrCdn, `release/vt.${language}.user.js?timestamp=${version}`);
        break;
    case "userscript_debug":
        script.src = `http://127.0.0.1:7000/release/vt.debug.${language}.user.js?timestamp=` + parseInt(Date.now());
        break;
    case "website":
        script.src = getCdnPath(encodeFastlyJsdelivrCdn, `release/vt.${language}.website.js?timestamp=${version}`);
        break;
    case "website_debug":
        script.src = `http://127.0.0.1:7000/release/vt.debug.${language}.website.js?timestamp=` + parseInt(Date.now());
        break;
}

if (cachedVt != null) {
    InsertInlineScript(cachedVt);
}
setTimeout(() => {
    if (!ExtensionInitSuccess) {
        (document.body || document.documentElement).appendChild(script);
        if (isWebsite) {
            // keep this inline inject because shark browser needs this
            InsertInlineJs(script.src);
        }
        try {
            GM_addElement('script', {
                src: script.src,
                type: 'text/javascript'
            })
        } catch { }
    }
}, 10);

// fallback to china service
setTimeout(async () => {
    try {
        document.querySelector("#videoTogetherLoading").remove()
    } catch { }
    if (type == "Chrome" || type == "Firefox" || type == "Safari") {
        return;
    }
    if (!ExtensionInitSuccess) {
        let script = document.createElement('script');
        script.type = 'text/javascript';
        const chinaCdnB = await getChinaCdnB();
        script.src = getCdnPath(chinaCdnB, `release/vt.${language}.user.js`);
        (document.body || document.documentElement).appendChild(script);
        try {
            if (isWebsite) {
                InsertInlineJs(script.src);
            }

            GM_addElement('script', {
                src: script.src,
                type: 'text/javascript'
            })
        } catch (e) { };
    }
}, 5000);

//*/
    }

    function filter(e) {
        let target = e.target;

        if (target.id != "videoTogetherLoading") {
            return;
        }

        target.moving = true;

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

        function dr(event) {
            if (!target.moving) {
                return;
            }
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

        function endDrag() {
            target.moving = false;
        }
        target.onmouseup = endDrag;
        target.ontouchend = endDrag;
    }
    document.onmousedown = filter;
    document.ontouchstart = filter;
})();