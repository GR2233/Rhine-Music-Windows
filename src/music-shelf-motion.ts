/**
 * 专辑架第一阶段动效的纯计算。
 *
 * 这里只做数字，不碰 Three 对象：既方便单独调参，也避免每帧创建临时对象。
 * 所有函数都只在交互期间被调用，静止时不会增加绘制。
 */

const TAU = Math.PI * 2;

/** 选中卡片时，附近卡片向外让开的垂直位移（世界单位）。 */
export function shelfNeighborLift(
  row: number,
  lane: number,
  selectedRow: number,
  selectedLane: number,
  detail: number,
): number {
  if (detail > 0.25) return 0;
  const rowNear = 1 - Math.min(1, Math.abs(row - selectedRow) / 3.2);
  const laneNear = 1 - Math.min(1, Math.abs(lane - selectedLane) / 1.6);
  const weight = rowNear * laneNear;
  if (weight <= 0) return 0;
  const direction = row === selectedRow ? 0 : Math.sign(row - selectedRow);
  return direction * 0.045 * weight;
}

/** 让位时的轻微前压，制造“被挤开”的层次；比纯上下位移更自然。 */
export function shelfNeighborDepth(
  row: number,
  lane: number,
  selectedRow: number,
  selectedLane: number,
  detail: number,
): number {
  if (detail > 0.25) return 0;
  const rowNear = 1 - Math.min(1, Math.abs(row - selectedRow) / 3.2);
  const laneNear = 1 - Math.min(1, Math.abs(lane - selectedLane) / 1.6);
  return 0.045 * rowNear * laneNear;
}

/**
 * 抽离前的“解锁”下沉：placement 进度最开始的 22% 先下压，再整体抬起。
 * 返回负值，直接加到选中卡片的高度上。
 */
export function extractionAnticipation(progress: number): number {
  if (progress <= 0 || progress >= 0.22) return 0;
  return -0.11 * Math.sin((progress / 0.22) * Math.PI);
}

/** 列/行快速移动时给相机一点滚转，停下自动回正。 */
export function shelfCameraRoll(laneVelocity: number, shoulderVelocity: number): number {
  const roll = -laneVelocity * 0.0055 - shoulderVelocity * 0.0018;
  return Math.max(-0.012, Math.min(0.012, roll));
}

/** 悬停卡片的抬升和朝向；参数是平滑后的指针位置（-0.5 ~ 0.5）。 */
export function shelfHoverLift(): number {
  return 0.05;
}

export function shelfHoverYaw(pointerX: number): number {
  return Math.max(-0.05, Math.min(0.05, pointerX * 0.1));
}

export function shelfHoverPitch(pointerY: number): number {
  return Math.max(-0.03, Math.min(0.03, pointerY * 0.06));
}

/** 供调试或以后接入节拍动效使用。 */
export function shelfPulseEnvelope(age: number, life: number): number {
  if (age <= 0 || age >= life) return 0;
  return Math.sin((age / life) * Math.PI) * Math.cos((age / life) * TAU);
}
