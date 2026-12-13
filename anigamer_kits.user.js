// ==UserScript==
// @name         AniGamerKit
// @namespace    https://github.com/akalivaty/anigamerkit
// @version      1.6.2
// @description  Enhance your experience of anime journey with AniGamerKit!
// @author       yuva
// @match        https://ani.gamer.com.tw/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=gamer.com.tw
// @updateURL    https://github.com/akalivaty/anigamerkit/releases/latest/download/anigamer_kits.user.js
// @downloadURL  https://github.com/akalivaty/anigamerkit/releases/latest/download/anigamer_kits.user.js
// @run-at       document-start
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      bahamut.com.tw
// @connect      api.bgm.tv
// @connect      next.bgm.tv
// @connect      cdn.jsdelivr.net
// @connect      unpkg.com
// ==/UserScript==

onDomReady(() => {

    const DEFAULT_SETTINGS = {
        autoExpandMenu: true,
        showVideoPoster: true,
        enableFloatingVideo: true,
        floatingVideoWidthPercent: 30,
        continuousPlayMode: 'off',
        enableCenteredDanmukuBox: true,
        danmukuBoxOpacity: 35,
        enableSpeedControlShortcut: true,
        enableAutoInputPaymentInfo: true,
        enableSkipVideo: true,
        skipDuration: 89,
        phoneBarcode: "",
        enableBangumiSync: false,
        enableBangumiComments: false,
    };

    injectStyles();
    filterPage(DEFAULT_SETTINGS);
    createFloatingButton(DEFAULT_SETTINGS);
    createDailyQuizButton();
});
