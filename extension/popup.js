const selectorInput = document.getElementById("selector");
const dateInput = document.getElementById("date");
const timeInput = document.getElementById("time");
const tabInfo = document.getElementById("tabInfo");
const tabList = document.getElementById("tabList");
const positionInfo = document.getElementById("positionInfo");
const capturePositionButton = document.getElementById("capturePosition");
const scheduleButton = document.getElementById("schedule");
const clearButton = document.getElementById("clear");
const clearLogsButton = document.getElementById("clearLogs");
const status = document.getElementById("status");
const logList = document.getElementById("logList");

let selectedTabId = null;
let selectedTabTitle = null;
let capturedPosition = null;

function setTabInfo(tabId, title) {
  selectedTabId = tabId;
  selectedTabTitle = title;
  tabInfo.textContent = `Tab #${tabId}: ${title}`;
}

function renderTabs(tabs) {
  tabList.innerHTML = "";
  if (!tabs.length) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "No tabs found.";
    tabList.appendChild(empty);
    return;
  }

  tabs.forEach((tab) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tab-item";
    button.dataset.tabId = String(tab.id);
    if (tab.id === selectedTabId) {
      button.classList.add("active");
    }

    const title = document.createElement("span");
    title.textContent = tab.title || "Untitled";
    const idTag = document.createElement("span");
    idTag.textContent = `#${tab.id}`;

    button.appendChild(title);
    button.appendChild(idTag);
    button.addEventListener("click", () => {
      setTabInfo(tab.id, tab.title || "Untitled");
      document.querySelectorAll(".tab-item").forEach((item) => {
        item.classList.toggle("active", item.dataset.tabId === String(tab.id));
      });
    });

    tabList.appendChild(button);
  });
}

function updatePositionInfo() {
  if (!capturedPosition) {
    positionInfo.textContent = "No position captured.";
    return;
  }
  positionInfo.textContent = `x:${capturedPosition.x}, y:${capturedPosition.y}`;
}

function formatDateTime(date) {
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`;
}

function parseTargetTime() {
  const timeValue = timeInput.value;
  if (!timeValue) {
    return null;
  }

  const [timePart, msPart] = timeValue.split(".");
  const [hours, minutes, seconds] = timePart.split(":").map((value) => Number(value));
  const milliseconds = msPart ? Number(msPart.padEnd(3, "0")) : 0;

  if ([hours, minutes, seconds, milliseconds].some((value) => Number.isNaN(value))) {
    return null;
  }

  const dateValue = dateInput.value;
  const now = new Date();
  const target = new Date();

  if (dateValue) {
    const [day, month, year] = dateValue.split("/").map((value) => Number(value));
    if ([day, month, year].some((value) => Number.isNaN(value))) {
      return null;
    }
    if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }
    target.setFullYear(year, month - 1, day);
    if (
      target.getFullYear() !== year ||
      target.getMonth() !== month - 1 ||
      target.getDate() !== day
    ) {
      return null;
    }
  } else {
    target.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  }

  target.setHours(hours, minutes, seconds, milliseconds);

  if (!dateValue && target <= now) {
    target.setDate(target.getDate() + 1);
  }

  return target;
}

function renderLogs(logs) {
  logList.innerHTML = "";
  if (!logs || logs.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No logs yet.";
    logList.appendChild(item);
    return;
  }

  logs.slice(0, 10).forEach((entry) => {
    const item = document.createElement("li");
    item.textContent = `${entry.time} - ${entry.status}`;
    logList.appendChild(item);
  });
}

async function loadState() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  renderTabs(tabs);

  const stored = await chrome.storage.local.get(["settings", "logs"]);
  if (stored.settings) {
    selectorInput.value = stored.settings.selector || "";
    if (stored.settings.tabId && stored.settings.tabTitle) {
      setTabInfo(stored.settings.tabId, stored.settings.tabTitle);
    }
    if (stored.settings.position) {
      capturedPosition = stored.settings.position;
    }
    if (stored.settings.targetTime) {
      status.textContent = `Scheduled: ${stored.settings.targetTime}`;
    }
  }

  updatePositionInfo();
  renderLogs(stored.logs || []);
}

capturePositionButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "startCapture" });
  status.textContent = "Click on the page to capture position.";
});

scheduleButton.addEventListener("click", async () => {
  const selector = selectorInput.value.trim();
  if (!selector && !capturedPosition) {
    status.textContent = "Please enter a selector or capture a position.";
    return;
  }
  if (!selectedTabId) {
    status.textContent = "Please choose a target tab.";
    return;
  }
  if (dateInput.value && !/^\d{2}\/\d{2}\/\d{4}$/.test(dateInput.value.trim())) {
    status.textContent = "Date must be in dd/mm/yyyy.";
    return;
  }
  if (!timeInput.value) {
    status.textContent = "Please enter a time.";
    return;
  }

  const targetDate = parseTargetTime();
  if (!targetDate) {
    status.textContent = "Please enter a valid time.";
    return;
  }

  const payload = {
    selector,
    tabId: selectedTabId,
    tabTitle: selectedTabTitle,
    when: targetDate.getTime(),
    displayTime: formatDateTime(targetDate),
    position: capturedPosition,
  };

  await chrome.runtime.sendMessage({ type: "schedule", payload });
  status.textContent = `Scheduled: ${payload.displayTime}`;
});

clearButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "clear" });
  status.textContent = "Schedule cleared.";
});

clearLogsButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "clearLogs" });
  status.textContent = "Logs cleared.";
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.logs) {
    renderLogs(changes.logs.newValue || []);
  }
  if (area === "local" && changes.settings?.newValue?.position) {
    capturedPosition = changes.settings.newValue.position;
    updatePositionInfo();
  }
});

loadState();
