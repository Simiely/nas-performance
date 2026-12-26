export const DOCKER_SORT_KEY = "nas-performance.docker-sort";
export const DOCKER_SORTS = ["default", "cpu", "mem", "name"];
export const DEFAULT_DOCKER_SORT = "default";
export const POLL_MS = 2000;
export const MAX_POINTS = 60;

export function readDockerSort() {
  try {
    const v = localStorage.getItem(DOCKER_SORT_KEY);
    return DOCKER_SORTS.includes(v) ? v : DEFAULT_DOCKER_SORT;
  } catch { return DEFAULT_DOCKER_SORT; }
}
export function saveDockerSort(v) {
  try { localStorage.setItem(DOCKER_SORT_KEY, v); } catch {}
}

export const state = {
  paused: false,
  suspended: false,
  hiddenAt: 0,
  timer: null,
  inFlight: false,
  abortController: null,
  lastData: null,
  history: [],
  trendMetric: "cpu",
  trendHoverIndex: null,
  noticeSignature: null,
  dockerListSignature: null,
  hiddenListSignature: null,
  toolsSignature: null,
  thermalSensorsSignature: null,
  dockerSort: readDockerSort(),
  noticeFocus: null,
  trendFocus: null,
  dockerFocus: null,
  moreFocus: null,
  storageSummary: "",
  toolSummary: "",
  revealedDocker: null,
  press: null,
  suppressClickUntil: 0,
};
