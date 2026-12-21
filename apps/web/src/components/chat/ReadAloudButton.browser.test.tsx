import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  EnvironmentId,
  type ReadAloudSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { readAloudController } from "../../speech/readAloud";
import { environmentSession } from "../../state/session";
import { TooltipProvider } from "../ui/tooltip";
import { ReadAloudButton } from "./ReadAloudButton";

function withReadAloudSettings(initial: ReadAloudSettings) {
  const previous = getClientSettings();
  const set = (readAloud: ReadAloudSettings) =>
    __setClientSettingsForTests({ ...previous, readAloud });
  set(initial);
  return { set, [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
}

function createSpeechStore() {
  const listeners = new Set<() => void>();
  let state: ReadAloudState = { id: null, status: "idle" };
  return {
    listeners,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(next: ReadAloudState) {
      return act(() => {
        state = next;
        for (const listener of listeners) listener();
      });
    },
  };
}

it("subscribes and warms only while enabled", async () => {
  const local = {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "local",
    environmentId: EnvironmentId.make("read-aloud-test"),
  } satisfies ReadAloudSettings;
  using settings = withReadAloudSettings(DEFAULT_READ_ALOUD_SETTINGS);
  const speech = createSpeechStore();
  using subscribe = vi.spyOn(readAloudController, "subscribe").mockImplementation(speech.subscribe);
  using _snapshot = vi
    .spyOn(readAloudController, "getSnapshot")
    .mockImplementation(speech.getSnapshot);
  using toggle = vi.spyOn(readAloudController, "toggle").mockResolvedValue(undefined);
  // Let local warmup look up its environment, but keep it disconnected.
  using connection = vi
    .spyOn(environmentSession, "preparedConnectionValueAtom")
    .mockReturnValue(Atom.make(Option.none()));

  const reply = () => <ReadAloudButton id="a" text="Hello" />;
  await using screen = await render(reply());
  expect(screen.container.querySelector("button")).toBeNull();
  expect(subscribe).not.toHaveBeenCalled();
  expect(connection).not.toHaveBeenCalled();

  settings.set(local);
  await screen.rerender(reply());
  expect(speech.listeners.size).toBe(1);
  expect(connection).toHaveBeenCalledWith(local.environmentId);
  await act(() => screen.container.querySelector("button")!.click());
  expect(toggle).toHaveBeenCalledWith("a", "Hello", local);

  connection.mockClear();
  settings.set(DEFAULT_READ_ALOUD_SETTINGS);
  await screen.rerender(reply());
  expect(screen.container.querySelector("button")).toBeNull();
  expect(speech.listeners.size).toBe(0);
  expect(connection).not.toHaveBeenCalled();
});

it("renders only changes to this reply’s action or error", async () => {
  using _settings = withReadAloudSettings({ ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" });
  const speech = createSpeechStore();
  using _subscribe = vi
    .spyOn(readAloudController, "subscribe")
    .mockImplementation(speech.subscribe);
  using _snapshot = vi
    .spyOn(readAloudController, "getSnapshot")
    .mockImplementation(speech.getSnapshot);
  const commit = vi.fn();
  // Keep the popup closed so its layout updates don't count as speech updates.
  await using _screen = await render(
    <Profiler id="a" onRender={commit}>
      <ReadAloudButton id="a" text="Hello" />
    </Profiler>,
  );
  const expectRender = async (state: ReadAloudState) => {
    commit.mockClear();
    await speech.publish(state);
    expect(commit).toHaveBeenCalled();
  };

  await expectRender({ id: "a", status: "loading" });
  await expectRender({ id: "a", status: "playing" });
  commit.mockClear();
  await speech.publish({ id: "a", status: "playing" });
  expect(commit).not.toHaveBeenCalled();

  await expectRender({ id: "a", status: "paused" });
  await expectRender({ id: "a", status: "error", error: "Voice unavailable" });
  await expectRender({ id: "a", status: "error", error: "stop" });
  await expectRender({ id: "a", status: "error", error: "" });
  await expectRender({ id: null, status: "idle" });
  commit.mockClear();
  await speech.publish({ id: "b", status: "playing" });
  await speech.publish({ id: "b", status: "error", error: "Other reply" });
  expect(commit).not.toHaveBeenCalled();
});

it("updates the hovered tooltip and ARIA attributes as speech changes", async () => {
  using _settings = withReadAloudSettings({ ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" });
  const speech = createSpeechStore();
  using _subscribe = vi
    .spyOn(readAloudController, "subscribe")
    .mockImplementation(speech.subscribe);
  using _snapshot = vi
    .spyOn(readAloudController, "getSnapshot")
    .mockImplementation(speech.getSnapshot);
  await using screen = await render(
    <TooltipProvider delay={0}>
      <ReadAloudButton id="a" text="Hello" />
    </TooltipProvider>,
  );
  const button = screen.getByRole("button");
  const tooltipText = () => document.querySelector('[data-slot="tooltip-popup"]')?.textContent;
  await speech.publish({ id: "b", status: "playing" });
  await speech.publish({ id: "b", status: "error", error: "Other reply" });
  await userEvent.hover(button);
  await expect.poll(tooltipText).toBe("Read aloud");

  await speech.publish({ id: "a", status: "loading" });
  await expect.poll(tooltipText).toBe("Cancel speech generation");
  await speech.publish({ id: "a", status: "playing" });
  await expect.element(button).toHaveAttribute("aria-pressed", "true");
  await expect.poll(tooltipText).toBe("Stop reading");
  await speech.publish({ id: "a", status: "playing" });
  await speech.publish({ id: "a", status: "paused" });
  await expect.element(button).toHaveAttribute("aria-label", "Resume reading");

  await speech.publish({ id: "a", status: "error", error: "Voice unavailable" });
  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  await expect.poll(tooltipText).toBe("Voice unavailable");
  await speech.publish({ id: "a", status: "error", error: "stop" });
  await expect.poll(tooltipText).toBe("stop");
  await speech.publish({ id: "a", status: "error", error: "" });
  await expect.poll(tooltipText).toBe("Read aloud");
});
