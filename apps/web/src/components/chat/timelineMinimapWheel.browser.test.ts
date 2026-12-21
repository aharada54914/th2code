import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../../test/render";
import { forwardWheelToTimeline } from "./timelineMinimapWheel";

function mountTimeline() {
  const timeline = document.createElement("div");
  timeline.style.cssText = "height: 200px; overflow-y: auto;";
  const content = document.createElement("div");
  content.style.height = "2000px";
  timeline.append(content);
  document.body.append(timeline);
  return Object.assign(timeline, { [Symbol.dispose]: () => timeline.remove() });
}

function wheel(deltaY: number, wheelDeltaY: number): WheelEvent {
  const init = { cancelable: true, deltaY, wheelDeltaY };
  return new WheelEvent("wheel", init);
}

describe("forwardWheelToTimeline", () => {
  it.each([-12, 12])("scrolls by deltaY %i when deltaX dominates", (deltaY) => {
    using timeline = mountTimeline();
    timeline.scrollTop = 100;
    const forwarded = vi.fn();
    timeline.addEventListener("wheel", forwarded);
    const init = { cancelable: true, deltaX: 80, deltaY, wheelDeltaY: -3 * deltaY, view: window };
    const event = new WheelEvent("wheel", init);
    forwardWheelToTimeline(event, timeline);
    expect(event.defaultPrevented).toBe(true);
    expect(forwarded).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ deltaX: 80, deltaY }),
    );
    expect(timeline.scrollTop).toBe(100 + deltaY);
  });

  it.each([
    { ctrlKey: true, deltaY: 12 },
    { shiftKey: true, deltaY: 12 },
    { deltaX: 80, deltaY: 0 },
  ])("leaves browser gestures untouched %o", (init) => {
    using timeline = mountTimeline();
    const forwarded = vi.fn();
    timeline.addEventListener("wheel", forwarded);
    const event = new WheelEvent("wheel", { cancelable: true, ...init });
    forwardWheelToTimeline(event, timeline);
    expect(event.defaultPrevented).toBe(false);
    expect(forwarded).not.toHaveBeenCalled();
    expect(timeline.scrollTop).toBe(0);
  });

  it("respects cancellation before and during forwarding", () => {
    using timeline = mountTimeline();
    const cancel = vi.fn((event: WheelEvent) => event.preventDefault());
    timeline.addEventListener("wheel", cancel);
    const event = wheel(120, -360);
    event.preventDefault();
    forwardWheelToTimeline(event, timeline);
    expect(cancel).not.toHaveBeenCalled();
    forwardWheelToTimeline(wheel(120, -360), timeline);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(timeline.scrollTop).toBe(0);
  });

  it.each([["macOS", -360]])("scrolls %s trackpad deltas immediately", (_platform, wheelDeltaY) => {
    using timeline = mountTimeline();
    forwardWheelToTimeline(wheel(120, wheelDeltaY), timeline);
    expect(timeline.scrollTop).toBe(120);
  });

  it("glides mouse wheel notches and accumulates them", () => {
    using timeline = mountTimeline();
    using _timers = fakeTimers();
    forwardWheelToTimeline(wheel(100, -120), timeline);
    forwardWheelToTimeline(wheel(100, -120), timeline);
    expect(timeline.scrollTop).toBe(0);
    vi.advanceTimersByTime(75);
    expect(timeline.scrollTop).toBeGreaterThan(0);
    expect(timeline.scrollTop).toBeLessThan(200);
    vi.advanceTimersByTime(100);
    expect(timeline.scrollTop).toBe(200);
  });
});
