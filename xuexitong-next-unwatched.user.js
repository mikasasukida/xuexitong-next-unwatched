// ==UserScript==
// @name         学习通：视频结束后切到下一未完成章节
// @namespace    local.xuexitong.next-unwatched
// @version      0.4.0
// @description  适用于各学校同结构的学习通课程页：视频结束后切到下一个未完成章节。
// @match        *://*/mycourse/studentstudy*
// @match        *://*.chaoxing.com/*
// @match        *://*.gdhkmooc.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const MESSAGE = 'xuexitong-video-ended-v1';
  const allowedHost = host => host === location.hostname ||
    host === 'gdhkmooc.com' || host.endsWith('.gdhkmooc.com') ||
    host === 'chaoxing.com' || host.endsWith('.chaoxing.com');

  // 播放器通常在 iframe 内。只传递“自然播完”事件，不读写学习记录。
  const seenVideos = new WeakSet();
  function tryPlayHere() {
    const video = [...document.querySelectorAll('video')].find(v => !v.ended && v.paused);
    video?.play().catch(() => window.top.postMessage({ type: MESSAGE, action: 'blocked' }, '*'));
    document.querySelectorAll('iframe').forEach(frame => {
      frame.contentWindow?.postMessage({ type: MESSAGE, action: 'play' }, '*');
    });
  }
  function bindVideos() {
    document.querySelectorAll('video').forEach(video => {
      if (seenVideos.has(video)) return;
      seenVideos.add(video);
      const announce = () => window.top.postMessage({ type: MESSAGE, action: 'ready' }, '*');
      if (video.readyState >= 1) announce();
      else video.addEventListener('loadedmetadata', announce, { once: true });
      video.addEventListener('ended', () => {
        if (!video.duration || video.currentTime < video.duration - 1) return;
        window.top.postMessage({ type: MESSAGE, action: 'ended' }, '*');
      });
    });
  }
  bindVideos();
  new MutationObserver(bindVideos).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('message', event => {
    if (event.data?.type !== MESSAGE || event.data.action !== 'play') return;
    if (event.source !== window.top) return;
    tryPlayHere();
  });

  if (window !== window.top || !location.pathname.startsWith('/mycourse/studentstudy') ||
      !document.querySelector('#coursetree, #mainid')) return;

  let enabled = sessionStorage.getItem('xuexitong-next-enabled') !== '0';
  let moving = false;
  let lastEndedAt = 0;
  const panel = document.createElement('button');
  Object.assign(panel.style, {
    position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483647',
    padding: '9px 12px', border: '1px solid #999', borderRadius: '8px',
    background: '#fff', color: '#222', cursor: 'pointer', boxShadow: '0 2px 8px #0003'
  });
  function status(message) {
    panel.textContent = `自动切下一未完成章节：${enabled ? '开' : '关'}${message ? ` · ${message}` : ''}`;
  }
  panel.addEventListener('click', () => {
    enabled = !enabled;
    sessionStorage.setItem('xuexitong-next-enabled', enabled ? '1' : '0');
    window.videoAutoPlay = enabled ? 1 : 0;
    status(enabled ? '尝试播放当前视频' : '已停止');
    if (enabled) tryPlayHere();
  });
  status('点击切换');
  document.body.appendChild(panel);
  window.videoAutoPlay = enabled ? 1 : 0;
  if (enabled) setTimeout(tryPlayHere, 1500);

  // 这套页面的播放器嵌在 #iframe 内的第二层 iframe，页面源码也直接访问其内容。
  // 从顶层补充监听，避免播放器 iframe 没有执行用户脚本时漏掉 ended 事件。
  const topBoundVideos = new WeakSet();
  function allVideos(doc = document, found = []) {
    found.push(...doc.querySelectorAll('video'));
    doc.querySelectorAll('iframe').forEach(frame => {
      try {
        if (frame.contentDocument?.documentElement) allVideos(frame.contentDocument, found);
      } catch { /* 跨域 iframe 无法从顶层读取。 */ }
    });
    return found;
  }
  function scanFrames(doc = document) {
    doc.querySelectorAll('video').forEach(video => {
      if (topBoundVideos.has(video)) return;
      topBoundVideos.add(video);
      video.addEventListener('ended', () => scheduleMove(video));
    });
    doc.querySelectorAll('iframe').forEach(frame => {
      try {
        if (frame.contentDocument?.documentElement) scanFrames(frame.contentDocument);
      } catch { /* 跨域播放器交给 iframe 内的消息监听器。 */ }
    });
  }
  setInterval(scanFrames, 1200);
  scanFrames();

  function currentChapterId() {
    return document.querySelector('#chapterIdid')?.value ||
      document.querySelector('#curChapterId')?.value ||
      new URLSearchParams(location.search).get('chapterId');
  }

  function activeCardId() {
    return document.querySelector('#prev_tab .prev_ul li.active')?.getAttribute('cardid') || '';
  }

  function chapterRows() {
    return [...document.querySelectorAll('#coursetree .posCatalog_select[id^="cur"]')];
  }

  function currentIndex(rows) {
    const chapterId = currentChapterId();
    return rows.findIndex(row => row.id === `cur${chapterId}` ||
      row.classList.contains('posCatalog_active'));
  }

  function isUnfinished(row) {
    // 这套页面用橙色任务点数字标记未完成；绿色对勾表示完成。
    return !!row.querySelector('.orange01, .orangeNew, .catalog_points_yi');
  }

  function moveNext() {
    if (!enabled || moving) return;
    const rows = chapterRows();
    const index = currentIndex(rows);
    if (index < 0) { status('没识别到当前章节'); return; }
    const next = rows.slice(index + 1).find(isUnfinished);
    if (!next) { status('后面没有明确标记未完成的章节'); return; }
    const link = next.querySelector('.posCatalog_name') || next;
    moving = true;
    status(`正在切换到 ${link.textContent.trim().slice(0, 24)}`);
    link.click();
    setTimeout(() => {
      moving = false;
      status(currentChapterId() === next.id.slice(3) ? '已切换，等待视频结束' : '点击未生效，请反馈此提示');
    }, 5000);
  }

  function scheduleMove(video = null) {
    if (!enabled || Date.now() - lastEndedAt < 10000) return;
    lastEndedAt = Date.now();
    const chapterId = currentChapterId();
    const cardId = activeCardId();
    status('检测到视频结束，等待平台切换');
    // 优先给页面原有的“下一视频”逻辑时间；它能处理同章多视频和卡片。
    setTimeout(() => {
      if (!enabled || currentChapterId() !== chapterId || activeCardId() !== cardId) return;
      const pending = allVideos().find(v => !v.ended && v !== video);
      if (pending) {
        if (pending.paused) pending.play().catch(() => status('同章还有视频，请点播放'));
        return;
      }
      if (video && !video.ended) return; // 页面可能已在同一个播放器中载入下一视频。
      if (video && !video.isConnected) return;
      moveNext();
    }, 10000);
  }

  window.addEventListener('message', event => {
    if (!enabled || event.data?.type !== MESSAGE) return;
    try {
      if (!allowedHost(new URL(event.origin).hostname)) return;
    } catch { return; }
    if (event.data.action === 'ready') {
      status('已识别播放器，尝试播放');
      event.source?.postMessage({ type: MESSAGE, action: 'play' }, event.origin);
      return;
    }
    if (event.data.action === 'blocked') {
      status('浏览器拦截了自动播放，请点一次播放');
      return;
    }
    if (event.data.action === 'ended') scheduleMove();
  });
})();
