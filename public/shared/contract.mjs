// 前后端共享契约：阈值、严重级别顺序、校验上限与规则
// 唯一权威表示（DRY）：服务端提醒规则与浏览器状态胶囊都从这里读取。

export const LIMITS = {
  maxIgnoredNotices: 200,
  maxHiddenContainers: 200,
  maxJsonBodyBytes: 4096,
};

export const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

export const THRESHOLDS = {
  // 状态胶囊（卡片）阈值
  cpu: { levelWarn: 75, levelAlert: 90, warn: 90, critical: 95 },
  memory: { levelWarn: 75, levelAlert: 90, warn: 90, critical: 95 },
  thermal: { levelWarn: 70, levelAlert: 85, warn: 70, critical: 85 },
  storage: { warn: 90, critical: 95 },
};

export const NOTICE_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
export const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
