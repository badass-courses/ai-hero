// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { unsubscribeAction } = vi.hoisted(() => ({
  unsubscribeAction: vi.fn(async (_state: unknown, form: FormData) => ({
    status: "done",
    stopped:
      form.get("stop") === "all-marketing" ? "all-marketing" : "cohort-updates",
  })),
}));
vi.mock("./actions", () => ({ unsubscribeAction }));
vi.mock("next/link", () => ({
  default: ({ href, children }: React.ComponentProps<"a">) => (
    <a href={href}>{children}</a>
  ),
}));

import { CohortUnsubscribeForm } from "./cohort-unsubscribe-form";

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unsubscribeAction.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (onNewsletter: boolean) =>
  act(async () =>
    root.render(
      <CohortUnsubscribeForm
        hiddenFields={{ preference: "cohorts" }}
        onNewsletter={onNewsletter}
        managePreferencesHref="/preferences"
      />,
    ),
  );
const press = (label: string) =>
  act(async () =>
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent === label)!
      .click(),
  );
const heading = () => host.querySelector("div")?.textContent;
const text = () => host.querySelector("p")?.textContent;
const posted = () => Object.fromEntries(unsubscribeAction.mock.calls[0]![1]);

const stillComes =
  "Login, purchase and team emails still come. So do reminders for a class you've joined.";

it("asks about cohort mail and says what still comes", async () => {
  await show(true);
  expect(heading()).toBe("Stop emails about our cohorts?");
  expect(text()).toBe(`You'll stay on the AI Hero newsletter. ${stillComes}`);
  expect(
    [...host.querySelectorAll("button")].map((button) => button.textContent),
  ).toEqual(["Stop these emails", "Stop all marketing emails"]);
});

it("the first button asks for cohort mail only", async () => {
  await show(true);
  await press("Stop these emails");
  expect(posted()).toEqual({ preference: "cohorts" });
  expect(heading()).toBe("You won't get any more emails about our cohorts.");
  expect(text()).toBe("You're still on the AI Hero newsletter.");
  expect(host.querySelector("button")).toBeNull();
});

it("doesn't mention the newsletter to somebody we don't know is on it", async () => {
  await show(false);
  expect(text()).toBe(stillComes);
  await press("Stop these emails");
  expect(host.textContent).not.toContain("newsletter");
});

it("the second button asks for all marketing mail", async () => {
  await show(true);
  await press("Stop all marketing emails");
  expect(posted()).toEqual({ preference: "cohorts", stop: "all-marketing" });
  expect(heading()).toBe(
    "You won't get any more marketing emails from AI Hero.",
  );
  expect(text()).toBe(stillComes);
});
