const ALARM_NAME = "autoClick";
const RETRY_INTERVAL_MS = 1000;
const RETRY_WINDOW_MS = 30000;
const BURST_WINDOW_MS = 3000;
const BURST_INTERVAL_MS = 1;
const CLICK_INTERVAL_MS = 100;
const DEBUG_RETRY_INTERVAL_MS = 100;

async function addLog(status) {
  const stored = await chrome.storage.local.get(["logs"]);
  const logs = stored.logs || [];
  const now = new Date();
  const ms = String(now.getMilliseconds()).padStart(3, "0");
  const time = `${now.toLocaleDateString()} ${now.toLocaleTimeString()}.${ms}`;
  const nextLogs = [{ time, status }, ...logs].slice(0, 20);
  await chrome.storage.local.set({ logs: nextLogs });
}

async function scheduleClick(payload) {
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.alarms.create(ALARM_NAME, { when: payload.when });
  await chrome.storage.local.set({
    settings: {
      selector: payload.selector,
      tabId: payload.tabId,
      tabTitle: payload.tabTitle,
      targetTime: payload.displayTime,
      retryUntil: payload.when + RETRY_WINDOW_MS,
      position: payload.position || null,
      pending: true,
    },
  });
  await addLog(`Scheduled for ${payload.displayTime}`);
}

async function clearSchedule() {
  await chrome.alarms.clear(ALARM_NAME);
  const stored = await chrome.storage.local.get(["settings"]);
  if (stored.settings?.tabId) {
    await stopPersistentClick(stored.settings.tabId);
  }
  await chrome.storage.local.remove(["settings"]);
  await addLog("Schedule cleared");
}

async function clearLogs() {
  await chrome.storage.local.set({ logs: [] });
}

async function clickSelector(tabId, selector) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (selectorValue) => {
      const element = document.querySelector(selectorValue);
      if (!element) {
        return { ok: false, status: "notFound", message: "Selector not found" };
      }
      if (element instanceof HTMLButtonElement && element.disabled) {
        return { ok: false, status: "disabled", message: "Button is disabled" };
      }
      element.click();
      return { ok: true, status: "clicked", message: "Clicked" };
    },
    args: [selector],
  });

  return result;
}

async function clickByPosition(tabId, position) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (coords) => {
      const element = document.elementFromPoint(coords.x, coords.y);
      if (!element) {
        return { ok: false, status: "notFound", message: "No element at position" };
      }
      if (element instanceof HTMLButtonElement && element.disabled) {
        return { ok: false, status: "disabled", message: "Button is disabled" };
      }
      element.click();
      return { ok: true, status: "clicked", message: "Clicked" };
    },
    args: [position],
  });

  return result;
}

async function getClickTarget(tabId, selector, position) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (payload) => {
      const { selectorValue, positionValue } = payload;
      if (selectorValue) {
        const element = document.querySelector(selectorValue);
        if (!element) {
          return { status: "notFound" };
        }
        if (element instanceof HTMLButtonElement && element.disabled) {
          return { status: "disabled" };
        }
        const rect = element.getBoundingClientRect();
        return {
          status: "ready",
          coords: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
          method: "selector",
        };
      }

      if (positionValue) {
        const element = document.elementFromPoint(positionValue.x, positionValue.y);
        if (!element) {
          return { status: "notFound" };
        }
        if (element instanceof HTMLButtonElement && element.disabled) {
          return { status: "disabled" };
        }
        return { status: "ready", coords: positionValue, method: "position" };
      }

      return { status: "notFound" };
    },
    args: [{ selectorValue: selector || null, positionValue: position || null }],
  });

  return result;
}

async function debugClick(tabId, coords) {
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, "1.3");
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: coords.x,
      y: coords.y,
      button: "left",
      clickCount: 1,
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: coords.x,
      y: coords.y,
      button: "left",
      clickCount: 1,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false };
  } finally {
    try {
      await chrome.debugger.detach(target);
    } catch (error) {
      // Ignore detach errors.
    }
  }
}

async function startPersistentClick(tabId, selector, position) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (payload) => {
      const { selectorValue, positionValue, intervalMs } = payload;
      if (window.__autoClickerInterval) {
        return;
      }

      const tryClick = () => {
        if (selectorValue) {
          const element = document.querySelector(selectorValue);
          if (element) {
            if (element instanceof HTMLButtonElement && element.disabled) {
              return;
            }
            element.click();
            chrome.runtime.sendMessage({ type: "clickedSuccess", method: "selector" });
            clearInterval(window.__autoClickerInterval);
            window.__autoClickerInterval = null;
            return;
          }
        }

        if (positionValue) {
          const element = document.elementFromPoint(positionValue.x, positionValue.y);
          if (element) {
            if (element instanceof HTMLButtonElement && element.disabled) {
              return;
            }
            element.click();
            chrome.runtime.sendMessage({ type: "clickedSuccess", method: "position" });
            clearInterval(window.__autoClickerInterval);
            window.__autoClickerInterval = null;
          }
        }
      };

      window.__autoClickerInterval = setInterval(tryClick, intervalMs);
    },
    args: [
      {
        selectorValue: selector || null,
        positionValue: position || null,
        intervalMs: CLICK_INTERVAL_MS,
      },
    ],
  });
}

async function stopPersistentClick(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      if (window.__autoClickerInterval) {
        clearInterval(window.__autoClickerInterval);
        window.__autoClickerInterval = null;
      }
    },
  });
}

async function burstClick(tabId, selector, position) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (payload) => {
      const { selectorValue, positionValue, timeoutMs, intervalMs } = payload;
      const start = Date.now();

      return new Promise((resolve) => {
        const timer = setInterval(() => {
          const elapsed = Date.now() - start;
          if (elapsed >= timeoutMs) {
            clearInterval(timer);
            resolve({ ok: false, status: "timeout", message: "Burst timeout" });
            return;
          }

          if (selectorValue) {
            const element = document.querySelector(selectorValue);
            if (element) {
              if (element instanceof HTMLButtonElement && element.disabled) {
                return;
              }
              element.click();
              clearInterval(timer);
              resolve({ ok: true, status: "clicked", method: "selector" });
              return;
            }
          }

          if (positionValue) {
            const element = document.elementFromPoint(positionValue.x, positionValue.y);
            if (element) {
              if (element instanceof HTMLButtonElement && element.disabled) {
                return;
              }
              element.click();
              clearInterval(timer);
              resolve({ ok: true, status: "clicked", method: "position" });
            }
          }
        }, intervalMs);
      });
    },
    args: [
      {
        selectorValue: selector || null,
        positionValue: position || null,
        timeoutMs: BURST_WINDOW_MS,
        intervalMs: BURST_INTERVAL_MS,
      },
    ],
  });

  return result;
}

async function startCapture() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    await addLog("No active tab for capture");
    return;
  }

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const overlay = document.createElement("div");
      overlay.style.position = "fixed";
      overlay.style.inset = "0";
      overlay.style.zIndex = "2147483647";
      overlay.style.background = "rgba(0,0,0,0.08)";
      overlay.style.cursor = "crosshair";
      overlay.style.backdropFilter = "blur(1px)";
      overlay.setAttribute("data-capture-overlay", "true");
      overlay.innerHTML =
        '<div style="position:fixed;top:16px;left:16px;background:#111;color:#fff;padding:8px 12px;border-radius:8px;font-size:12px;">Click to capture position</div>';
      document.body.appendChild(overlay);

      const handler = (event) => {
        event.preventDefault();
        event.stopPropagation();
        const coords = { x: event.clientX, y: event.clientY };
        chrome.runtime.sendMessage({ type: "captureCoords", coords });
        overlay.remove();
        window.removeEventListener("click", handler, true);
      };

      window.addEventListener("click", handler, true);
    },
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(["logs"]);
  if (!stored.logs) {
    await chrome.storage.local.set({ logs: [] });
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "schedule") {
    scheduleClick(message.payload).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "clear") {
    clearSchedule().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "clearLogs") {
    clearLogs().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "clickedSuccess") {
    chrome.storage.local.get(["settings"]).then(async (stored) => {
      if (stored.settings?.tabId) {
        await stopPersistentClick(stored.settings.tabId);
      }
      await chrome.alarms.clear(ALARM_NAME);
      await chrome.storage.local.set({
        settings: {
          ...stored.settings,
          pending: false,
        },
      });
    });
    addLog(`Clicked ${message.method === "position" ? "by position" : "by selector"}`);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "startCapture") {
    startCapture().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "captureCoords") {
    chrome.storage.local.get(["settings"]).then((stored) => {
      const settings = stored.settings || {};
      chrome.storage.local.set({
        settings: {
          ...settings,
          position: message.coords,
        },
      });
    });
    addLog(`Captured position x:${message.coords.x}, y:${message.coords.y}`);
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) {
    return;
  }

  const stored = await chrome.storage.local.get(["settings"]);
  const settings = stored.settings;
  if (!settings || !settings.tabId || (!settings.selector && !settings.position)) {
    await addLog("Missing settings for click");
    return;
  }
  if (!settings.pending) {
    return;
  }

  try {
    await chrome.tabs.get(settings.tabId);
  } catch (error) {
    await addLog("Target tab is not available");
    return;
  }

  try {
    await startPersistentClick(settings.tabId, settings.selector, settings.position);
    const target = await getClickTarget(
      settings.tabId,
      settings.selector,
      settings.position,
    );
    if (target?.status === "ready" && target.coords) {
      const result = await debugClick(settings.tabId, target.coords);
      if (result.ok) {
        await addLog(`Clicked ${target.method === "position" ? "by position" : "by selector"}`);
        await stopPersistentClick(settings.tabId);
        await chrome.alarms.clear(ALARM_NAME);
        await chrome.storage.local.set({
          settings: {
            ...settings,
            pending: false,
          },
        });
        return;
      }
      await addLog("Debugger click failed. Retrying...");
    } else if (target?.status === "disabled") {
      await addLog("Button disabled. Retrying...");
    } else if (target?.status === "notFound") {
      await addLog("Target not found. Retrying...");
    }

    await chrome.alarms.create(ALARM_NAME, { when: Date.now() + DEBUG_RETRY_INTERVAL_MS });
  } catch (error) {
    await addLog("Click error");
  }
});
