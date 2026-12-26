// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { unsubscribeAction } = vi.hoisted(() => ({
  unsubscribeAction: vi.fn(async () => ({ status: "done" })),
}));
vi.mock("./actions", () => ({ unsubscribeAction }));
vi.mock("next/link", () => ({
  default: ({ href, children }: React.ComponentProps<"a">) => (
    <a href={href}>{children}</a>
  ),
}));

import { UnsubscribeForm } from "./unsubscribe-form";

let root: Root;
let host: HTMLElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <UnsubscribeForm
        hiddenFields={{ preference: "newsletter" }}
        managePreferencesHref="/preferences"
      />,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const stillComes =
  "Login, purchase and team emails still come. So do reminders for a class you've joined.";

it("says before the press what stops and what still comes", () => {
  expect(host.querySelector("div")?.textContent).toBe(
    "Stop all marketing emails from AI Hero?",
  );
  expect(host.querySelector("p")?.textContent).toBe(
    `This includes course and cohort emails. ${stillComes}`,
  );
});

it("says after the press that it stopped and what still comes", async () => {
  await act(async () => host.querySelector("button")!.click());

  expect(unsubscribeAction).toHaveBeenCalledTimes(1);
  expect(host.querySelector("div")?.textContent).toBe(
    "You won't get any more marketing emails from AI Hero.",
  );
  expect(host.querySelector("p")?.textContent).toBe(stillComes);
  expect(host.querySelector("button")).toBeNull();
});
