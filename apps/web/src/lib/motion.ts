import type { MotionProps, Transition } from "motion/react";

const easeOut = [0.22, 1, 0.36, 1] as const;
const softEase = [0.2, 0.8, 0.2, 1] as const;

const transition = (duration: number, ease: Transition["ease"] = easeOut): Transition => ({
  duration,
  ease,
});

export const paneEnterMotion: MotionProps = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  transition: transition(0.2, easeOut),
};

export const paneHeaderSettleMotion: MotionProps = {
  initial: { opacity: 0.45, y: 3 },
  animate: { opacity: 1, y: 0 },
  transition: transition(0.16, easeOut),
};

export const sidebarRevealTransition: Transition = transition(0.24, easeOut);

export const contentEnterMotion: MotionProps = {
  initial: { opacity: 0, y: 4, scale: 0.985 },
  animate: { opacity: 1, y: 0, scale: 1 },
  transition: transition(0.16, easeOut),
};

export const treeEnterMotion: MotionProps = {
  initial: { opacity: 0, height: 0, y: -2 },
  animate: { opacity: 1, height: "auto", y: 0 },
  exit: { opacity: 0, height: 0, y: -2 },
  transition: {
    height: transition(0.2, easeOut),
    opacity: transition(0.15, softEase),
    y: transition(0.18, easeOut),
  },
};

export const sidebarRailEnterMotion: MotionProps = {
  initial: { opacity: 0, scale: 0.95 },
  animate: { opacity: 1, scale: 1 },
  transition: transition(0.18, easeOut),
};

export const sidebarPanelEnterMotion: MotionProps = {
  initial: { opacity: 0, x: -6 },
  animate: { opacity: 1, x: 0 },
  transition: transition(0.2, easeOut),
};

export const sidebarSelectionIndicatorTransition: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 36,
  mass: 0.8,
};

export const statusSettleMotion: MotionProps = {
  initial: { opacity: 0.35, scale: 0.88 },
  animate: { opacity: 1, scale: 1 },
  transition: transition(0.18),
};

export const selectionSettleMotion: MotionProps = {
  initial: { opacity: 0, scaleY: 0.25 },
  animate: { opacity: 1, scaleY: 1 },
  transition: {
    type: "spring",
    stiffness: 540,
    damping: 32,
    mass: 0.75,
  },
};

export const emptyStateEnterMotion: MotionProps = {
  initial: { opacity: 0, y: 8, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  transition: transition(0.24, easeOut),
};
