const STORAGE_KEY = "todaytrail.points.v1";
const MIN_DWELL_MINUTES = 10;
const CLUSTER_RADIUS_METERS = 120;

const state = {
  points: loadPoints(),
  watchId: null,
  stops: [],
};

const els = {
  todayDate: document.querySelector("#todayDate"),
  recordState: document.querySelector("#recordState"),
  pointCount: document.querySelector("#pointCount"),
  stopCount: document.querySelector("#stopCount"),
  distanceCount: document.querySelector("#distanceCount"),
  routePath: document.querySelector("#routePath"),
  stopMarkers: document.querySelector("#stopMarkers"),
  firstPoint: document.querySelector("#firstPoint"),
  lastPoint: document.querySelector("#lastPoint"),
  timeline: document.querySelector("#timeline"),
  startButton: document.querySelector("#startButton"),
  stopButton: document.querySelector("#stopButton"),
  importButton: document.querySelector("#importButton"),
  gpxInput: document.querySelector("#gpxInput"),
  posterButton: document.querySelector("#posterButton"),
  videoButton: document.querySelector("#videoButton"),
  clearButton: document.querySelector("#clearButton"),
  demoButton: document.querySelector("#demoButton"),
  posterCanvas: document.querySelector("#posterCanvas"),
  videoCanvas: document.querySelector("#videoCanvas"),
};

boot();

function boot() {
  els.todayDate.textContent = new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "full",
  }).format(new Date());

  bindEvents();
  update();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

function bindEvents() {
  els.startButton.addEventListener("click", startRecording);
  els.stopButton.addEventListener("click", stopRecording);
  els.importButton.addEventListener("click", () => els.gpxInput.click());
  els.gpxInput.addEventListener("change", handleGPXImport);
  els.posterButton.addEventListener("click", generatePoster);
  els.videoButton.addEventListener("click", generateVideo);
  els.clearButton.addEventListener("click", clearData);
  els.demoButton.addEventListener("click", loadDemo);
}

function startRecording() {
  if (!("geolocation" in navigator)) {
    setStatus("这个浏览器不支持定位。");
    return;
  }

  if (state.watchId !== null) return;

  setStatus("正在记录，保持页面打开更稳定。");
  state.watchId = navigator.geolocation.watchPosition(
    (position) => {
      const point = {
        lat: position.coords.latitude,
        lon: position.coords.longitude,
        accuracy: position.coords.accuracy,
        time: new Date(position.timestamp).toISOString(),
      };

      const last = state.points[state.points.length - 1];
      if (!last || haversineMeters(last, point) >= 8) {
        state.points.push(point);
        savePoints();
        update();
      }
    },
    (error) => {
      setStatus(`定位失败：${error.message}`);
      stopRecording();
    },
    {
      enableHighAccuracy: false,
      maximumAge: 60000,
      timeout: 30000,
    },
  );
}

function stopRecording() {
  if (state.watchId !== null) {
    navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }

  setStatus("记录已暂停");
}

async function handleGPXImport(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const imported = parseGPX(text);

    if (imported.length === 0) {
      setStatus("没有在 GPX 里找到轨迹点。");
      return;
    }

    state.points = mergePoints(state.points, imported);
    savePoints();
    setStatus(`已导入 ${imported.length} 个定位点。`);
    update();
  } catch (error) {
    setStatus(`导入失败：${error.message}`);
  } finally {
    event.target.value = "";
  }
}

function parseGPX(text) {
  const xml = new DOMParser().parseFromString(text, "application/xml");
  const parserError = xml.querySelector("parsererror");
  if (parserError) throw new Error("GPX 文件格式不正确");

  const nodes = [
    ...xml.querySelectorAll("trkpt"),
    ...xml.querySelectorAll("rtept"),
    ...xml.querySelectorAll("wpt"),
  ];

  return nodes
    .map((node, index) => {
      const lat = Number(node.getAttribute("lat"));
      const lon = Number(node.getAttribute("lon"));
      const timeNode = node.querySelector("time");
      const time = timeNode?.textContent
        ? new Date(timeNode.textContent).toISOString()
        : new Date(Date.now() + index * 60000).toISOString();

      return Number.isFinite(lat) && Number.isFinite(lon)
        ? { lat, lon, accuracy: 30, time }
        : null;
    })
    .filter(Boolean);
}

function update() {
  const points = sortedPoints(state.points);
  state.stops = detectStops(points);
  const distance = routeDistanceKm(points);

  els.pointCount.textContent = String(points.length);
  els.stopCount.textContent = String(state.stops.length);
  els.distanceCount.textContent = `${distance.toFixed(distance >= 10 ? 0 : 1)} km`;

  if (points.length > 0) {
    els.firstPoint.textContent = formatClock(points[0].time);
    els.lastPoint.textContent = formatClock(points[points.length - 1].time);
  } else {
    els.firstPoint.textContent = "暂无起点";
    els.lastPoint.textContent = "暂无终点";
  }

  drawRoute(points, state.stops);
  drawTimeline(state.stops);
}

function detectStops(points) {
  if (points.length < 2) return [];

  const stops = [];
  let cluster = [points[0]];

  for (const point of points.slice(1)) {
    const center = averagePoint(cluster);
    if (haversineMeters(center, point) <= CLUSTER_RADIUS_METERS) {
      cluster.push(point);
    } else {
      pushStop(cluster, stops);
      cluster = [point];
    }
  }

  pushStop(cluster, stops);
  return stops;
}

function pushStop(cluster, stops) {
  if (cluster.length < 2) return;

  const start = new Date(cluster[0].time);
  const end = new Date(cluster[cluster.length - 1].time);
  const minutes = (end - start) / 60000;
  if (minutes < MIN_DWELL_MINUTES) return;

  const center = averagePoint(cluster);
  stops.push({
    ...center,
    start: start.toISOString(),
    end: end.toISOString(),
    minutes,
    title: `停留点 ${stops.length + 1}`,
    sampleCount: cluster.length,
  });
}

function drawRoute(points, stops) {
  const projected = projectPoints(points);

  els.routePath.setAttribute("d", toSvgPath(projected));
  els.stopMarkers.innerHTML = "";

  if (points.length === 0) {
    els.stopMarkers.innerHTML = `
      <text x="360" y="260" text-anchor="middle" class="stop-label">导入 GPX 或开始记录</text>
    `;
    return;
  }

  const start = projected[0];
  const end = projected[projected.length - 1];
  els.stopMarkers.appendChild(markerElement(start.x, start.y, "start-pin"));
  els.stopMarkers.appendChild(markerElement(end.x, end.y, "end-pin"));

  const projectedStops = projectPoints(stops);
  projectedStops.slice(0, 8).forEach((stop, index) => {
    els.stopMarkers.appendChild(markerElement(stop.x, stop.y, "stop-pin"));
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("x", String(stop.x + 16));
    label.setAttribute("y", String(stop.y - 14));
    label.setAttribute("class", "stop-label");
    label.textContent = String(index + 1);
    els.stopMarkers.appendChild(label);
  });
}

function drawTimeline(stops) {
  if (stops.length === 0) {
    els.timeline.innerHTML = `
      <p class="empty-state">还没有识别到停留点。导入全天 GPX 后，系统会把半径 ${CLUSTER_RADIUS_METERS} 米内停留超过 ${MIN_DWELL_MINUTES} 分钟的位置整理出来。</p>
    `;
    return;
  }

  els.timeline.innerHTML = stops
    .map((stop) => `
      <article class="visit">
        <time>${formatClock(stop.start)} - ${formatClock(stop.end)}</time>
        <div>
          <strong>${stop.title}</strong>
          <p>停留 ${formatDuration(stop.minutes)}，${stop.sampleCount} 个点</p>
        </div>
      </article>
    `)
    .join("");
}

async function generatePoster() {
  const points = sortedPoints(state.points);
  const canvas = els.posterCanvas;
  drawPoster(canvas, points, state.stops, 1);
  const blob = await canvasToBlob(canvas, "image/png");
  shareOrDownload(blob, "todaytrail-poster.png", "image/png");
  setStatus("图片已生成。");
}

async function generateVideo() {
  const canvas = els.videoCanvas;
  if (!canvas.captureStream || !window.MediaRecorder) {
    setStatus("当前浏览器不支持直接录制视频，请先生成图片。");
    return;
  }

  const mimeType = pickVideoMimeType();
  if (!mimeType) {
    setStatus("当前浏览器没有可用的视频编码格式。");
    return;
  }

  const points = sortedPoints(state.points);
  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks = [];

  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });

  const done = new Promise((resolve) => {
    recorder.addEventListener("stop", resolve, { once: true });
  });

  recorder.start();

  const started = performance.now();
  const duration = 6500;

  await new Promise((resolve) => {
    function frame(now) {
      const progress = Math.min(1, (now - started) / duration);
      drawPoster(canvas, points, state.stops, progress);

      if (progress < 1) {
        requestAnimationFrame(frame);
      } else {
        resolve();
      }
    }

    requestAnimationFrame(frame);
  });

  recorder.stop();
  await done;

  const extension = mimeType.includes("mp4") ? "mp4" : "webm";
  const blob = new Blob(chunks, { type: mimeType });
  shareOrDownload(blob, `todaytrail-video.${extension}`, mimeType);
  setStatus("视频已生成。");
}

function drawPoster(canvas, points, stops, progress) {
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;

  ctx.fillStyle = "#f5f6f1";
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#142023";
  ctx.font = "800 72px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("TodayTrail", 70, 120);

  ctx.fillStyle = "#68736f";
  ctx.font = "600 38px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(new Intl.DateTimeFormat("zh-CN", { dateStyle: "full" }).format(new Date()), 70, 178);

  roundRect(ctx, 70, 240, 940, 760, 24, "#e8eee9");
  drawCanvasRoute(ctx, points, stops, 110, 285, 860, 650, progress);

  ctx.fillStyle = "#142023";
  ctx.font = "800 48px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("停留记录", 70, 1100);

  ctx.font = "700 36px -apple-system, BlinkMacSystemFont, sans-serif";
  if (stops.length === 0) {
    ctx.fillStyle = "#68736f";
    ctx.fillText("还没有足够的停留记录", 70, 1170);
  } else {
    stops.slice(0, 7).forEach((stop, index) => {
      const y = 1170 + index * 76;
      ctx.fillStyle = "#142023";
      ctx.fillText(`${index + 1}. ${stop.title}`, 70, y);
      ctx.fillStyle = "#17666b";
      ctx.fillText(formatDuration(stop.minutes), 760, y);
    });
  }

  ctx.fillStyle = "#68736f";
  ctx.font = "700 34px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(`${points.length} 个定位点`, 70, 1810);
  ctx.fillText(`${stops.length} 个停留点`, 770, 1810);
}

function drawCanvasRoute(ctx, points, stops, x, y, width, height, progress) {
  const projected = projectPoints(points, width, height, x, y);
  const stopProjected = projectPoints(stops, width, height, x, y);

  ctx.strokeStyle = "#c7d5cf";
  ctx.lineWidth = 12;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x + 60, y + height - 90);
  ctx.bezierCurveTo(x + 180, y + 80, x + 520, y + height + 40, x + width - 80, y + 90);
  ctx.stroke();

  if (projected.length > 1) {
    const visibleCount = Math.max(2, Math.floor(projected.length * progress));
    ctx.strokeStyle = "#17666b";
    ctx.lineWidth = 16;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(projected[0].x, projected[0].y);
    projected.slice(1, visibleCount).forEach((point) => ctx.lineTo(point.x, point.y));
    ctx.stroke();
  }

  stopProjected.slice(0, 7).forEach((stop, index) => {
    ctx.fillStyle = index === 0 ? "#d78a21" : "#df513f";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(stop.x, stop.y, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
}

function markerElement(x, y, className) {
  const marker = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  marker.setAttribute("cx", String(x));
  marker.setAttribute("cy", String(y));
  marker.setAttribute("r", "12");
  marker.setAttribute("class", className);
  return marker;
}

function projectPoints(points, width = 720, height = 520, offsetX = 0, offsetY = 0) {
  if (points.length === 0) return [];

  const padding = Math.min(width, height) * 0.12;
  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const latSpan = maxLat - minLat || 0.001;
  const lonSpan = maxLon - minLon || 0.001;

  return points.map((point) => ({
    x: offsetX + padding + ((point.lon - minLon) / lonSpan) * (width - padding * 2),
    y: offsetY + height - padding - ((point.lat - minLat) / latSpan) * (height - padding * 2),
  }));
}

function toSvgPath(points) {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(" ");
}

function routeDistanceKm(points) {
  let meters = 0;
  for (let index = 1; index < points.length; index += 1) {
    meters += haversineMeters(points[index - 1], points[index]);
  }
  return meters / 1000;
}

function haversineMeters(a, b) {
  const radius = 6371000;
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const deltaLat = toRad(b.lat - a.lat);
  const deltaLon = toRad(b.lon - a.lon);
  const hav =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(hav), Math.sqrt(1 - hav));
}

function toRad(value) {
  return (value * Math.PI) / 180;
}

function averagePoint(points) {
  return {
    lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length,
    lon: points.reduce((sum, point) => sum + point.lon, 0) / points.length,
  };
}

function sortedPoints(points) {
  return [...points].sort((a, b) => new Date(a.time) - new Date(b.time));
}

function mergePoints(existing, incoming) {
  const map = new Map();
  [...existing, ...incoming].forEach((point) => {
    map.set(`${point.time}-${point.lat.toFixed(6)}-${point.lon.toFixed(6)}`, point);
  });
  return sortedPoints([...map.values()]);
}

function loadPoints() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function savePoints() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.points));
}

function clearData() {
  if (!confirm("确定清空本地保存的行程点吗？这个操作不能撤销。")) {
    return;
  }

  stopRecording();
  state.points = [];
  savePoints();
  setStatus("数据已清空。");
  update();
}

function loadDemo() {
  const start = new Date();
  start.setHours(8, 20, 0, 0);
  const base = [
    [39.9929, 116.3105, 0],
    [39.993, 116.3107, 35],
    [39.9931, 116.3106, 95],
    [39.9942, 116.314, 120],
    [39.9945, 116.315, 140],
    [39.9944, 116.3151, 190],
    [39.9944, 116.3152, 245],
    [39.999, 116.322, 270],
    [40.0008, 116.328, 292],
    [40.001, 116.3282, 365],
    [40.0012, 116.3281, 430],
    [39.996, 116.334, 462],
    [39.993, 116.338, 510],
    [39.9928, 116.3382, 590],
  ];

  state.points = base.map(([lat, lon, minutes]) => ({
    lat,
    lon,
    accuracy: 30,
    time: new Date(start.getTime() + minutes * 60000).toISOString(),
  }));
  savePoints();
  setStatus("已载入示例行程。");
  update();
}

function setStatus(message) {
  els.recordState.textContent = message;
}

function formatClock(value) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatDuration(minutes) {
  const rounded = Math.max(1, Math.round(minutes));
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours > 0) return `${hours} 小时 ${rest} 分钟`;
  return `${rest} 分钟`;
}

function pickVideoMimeType() {
  const candidates = [
    "video/mp4;codecs=h264",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

function canvasToBlob(canvas, type) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.92));
}

async function shareOrDownload(blob, filename, type) {
  const file = new File([blob], filename, { type });

  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({
      files: [file],
      title: "TodayTrail",
      text: "今日行程素材",
    });
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function roundRect(ctx, x, y, width, height, radius, fillStyle) {
  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
  ctx.fill();
}
