// ==UserScript==
// @name         学习通：视频结束后切到下一未完成章节
// @namespace    local.xuexitong.next-unwatched
// @version      0.5.0
// @description  适用于各学校同结构的学习通课程页：视频结束后继续查找下一个未完成视频。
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
  const observedDocs = new WeakSet();
  function scanFrames(doc = document) {
    doc.querySelectorAll('video').forEach(video => {
      if (topBoundVideos.has(video)) return;
      topBoundVideos.add(video);
      video.addEventListener('ended', () => scheduleMove(video));
    });
    if (!observedDocs.has(doc)) {
      observedDocs.add(doc);
      new MutationObserver(() => scanFrames(doc)).observe(doc.documentElement, { childList: true, subtree: true });
    }
    doc.querySelectorAll('iframe').forEach(frame => {
      if (!frame.dataset.xuexitongScanBound) {
        frame.dataset.xuexitongScanBound = '1';
        frame.addEventListener('load', () => {
          try { if (frame.contentDocument?.documentElement) scanFrames(frame.contentDocument); } catch {}
        });
      }
      try {
        if (frame.contentDocument?.documentElement) scanFrames(frame.contentDocument);
      } catch { /* 跨域播放器交给 iframe 内的消息监听器。 */ }
    });
  }
  scanFrames();

  function currentCardVideos(doc = null, found = []) {
    if (!doc) {
      try { doc = document.querySelector('#iframe')?.contentDocument; } catch { return found; }
    }
    if (!doc) return found;
    found.push(...doc.querySelectorAll('video, #video_html5_api'));
    doc.querySelectorAll('iframe').forEach(frame => {
      try { if (frame.contentDocument?.documentElement) currentCardVideos(frame.contentDocument, found); } catch {}
    });
    return found;
  }

  function cardHasVideo() {
    try {
      const doc = document.querySelector('#iframe')?.contentDocument;
      return !!doc?.querySelector('video, #video_html5_api, iframe.ans-insertvideo-online');
    } catch { return false; }
  }

  function playCurrentCardVideo() {
    try { window.playFirstVideo?.(); } catch {}
    const video = currentCardVideos().find(item => !item.ended && item.paused);
    video?.play().catch(() => status('浏览器拦截播放；请前台点一次播放'));
  }

  function currentChapterId() {
    return document.querySelector('#chapterIdid')?.value ||
      document.querySelector('#coursetree .posCatalog_active[id^="cur"]')?.id.slice(3) ||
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

  function waitForChapterVideo(chapterId, timeout = 9000) {
    return new Promise(resolve => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (!enabled) {
          clearInterval(timer);
          resolve(false);
          return;
        }
        if (currentChapterId() === chapterId && cardHasVideo()) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 500);
    });
  }

  function waitForCardVideo(chapterId, cardId, timeout = 9000) {
    return new Promise(resolve => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (!enabled) {
          clearInterval(timer);
          resolve(false);
          return;
        }
        if (currentChapterId() === chapterId && activeCardId() === cardId && cardHasVideo()) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 500);
    });
  }

  async function advanceWithinChapter() {
    const tabs = [...document.querySelectorAll('#prev_tab .prev_ul li[cardid]')];
    const currentCard = activeCardId();
    const index = tabs.findIndex(tab => tab.getAttribute('cardid') === currentCard);
    if (index < 0 || index >= tabs.length - 1 || typeof window.changeDisplayContent !== 'function') return false;
    const chapterId = currentChapterId();
    const courseId = document.querySelector('#curCourseId')?.value;
    const clazzId = document.querySelector('#curClazzId')?.value;
    const attemptedCards = new Set();
    for (let i = index + 1; i < tabs.length && enabled; i++) {
      const cardId = tabs[i].getAttribute('cardid');
      if (!cardId || attemptedCards.has(cardId)) continue;
      attemptedCards.add(cardId);
      status('检查本章后续内容');
      try {
        window.changeDisplayContent(i + 1, tabs.length, chapterId, courseId, clazzId, '');
      } catch { continue; }
      const foundVideo = await waitForCardVideo(chapterId, cardId);
      if (foundVideo) {
        status('本章找到后续视频');
        playCurrentCardVideo();
        return true;
      }
    }
    return false;
  }

  async function advanceToNextVideo() {
    if (!enabled || moving) return;
    moving = true;
    const attempted = new Set();
    let attempts = 0;
    while (enabled && attempts++ < 50) {
      if (await advanceWithinChapter()) {
        moving = false;
        return;
      }
      const rows = chapterRows();
      const index = currentIndex(rows);
      if (index < 0) { status('没识别到当前章节'); break; }
      const next = rows.slice(index + 1).find(row => isUnfinished(row) && !attempted.has(row.id));
      if (!next) { status('后面没有未完成的视频任务'); break; }
      attempted.add(next.id);
      const nextId = next.id.slice(3);
      const title = next.querySelector('.posCatalog_name')?.textContent.trim() || next.textContent.trim();
      status(`检查下一项：${title.slice(0, 22)}`);
      try {
        const courseId = document.querySelector('#curCourseId')?.value;
        const clazzId = document.querySelector('#curClazzId')?.value;
        const cpi = document.querySelector('#curCpi')?.value;
        if (typeof window.getTeacherAjax === 'function' && courseId && clazzId && cpi) {
          window.getTeacherAjax(courseId, clazzId, nextId, cpi, '', '', 'false');
        } else {
          (next.querySelector('.posCatalog_name') || next).click();
        }
      } catch {
        (next.querySelector('.posCatalog_name') || next).click();
      }
      await new Promise(resolve => setTimeout(resolve, 700));
      const foundVideo = await waitForChapterVideo(nextId);
      if (foundVideo) {
        moving = false;
        status(`找到视频：${title.slice(0, 22)}`);
        playCurrentCardVideo();
        return;
      }
      // PPT、文档等没有视频的任务点不做完成标记，继续查找后面的未完成视频。
      if (currentChapterId() !== nextId) {
        status('章节加载未确认，继续检查');
      } else {
        status(`跳过无视频项：${title.slice(0, 20)}`);
      }
    }
    moving = false;
    if (enabled && attempts >= 50) status('连续查找次数已达上限');
  }

  function scheduleMove(video = null) {
    if (!enabled || Date.now() - lastEndedAt < 5000) return;
    lastEndedAt = Date.now();
    const chapterId = currentChapterId();
    const cardId = activeCardId();
    status(document.hidden ? '后台等待视频结束处理' : '视频结束，等待页面切换');
    setTimeout(async () => {
      if (!enabled) return;
      const chapterChanged = currentChapterId() !== chapterId;
      const cardChanged = activeCardId() !== cardId;
      if ((chapterChanged || cardChanged) && cardHasVideo()) {
        status('页面已切换到视频');
        playCurrentCardVideo();
        return;
      }
      const pending = currentCardVideos().find(v => !v.ended && v !== video);
      if (pending) {
        status('当前卡片还有视频，继续播放');
        if (pending.paused) pending.play().catch(() => status('浏览器拦截播放；请前台点一次播放'));
        return;
      }
      if (video && (!video.ended || !video.isConnected) && !chapterChanged && !cardChanged) return;
      await advanceToNextVideo();
    }, 5000);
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
