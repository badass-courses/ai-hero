import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyKitPreferenceLinkLocally: vi.fn(),
  acceptKitLinkPreferenceChange: vi.fn(),
  acceptKitLinkCohortUpdatesStop: vi.fn(),
  readKnownOnNewsletter: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/layout-client", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/server/logger", () => ({ log: mocks.log }));
vi.mock("@/lib/email-preferences", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/email-preferences")
  >("@/lib/email-preferences");
  return {
    ...actual,
    verifyKitPreferenceLinkLocally: mocks.verifyKitPreferenceLinkLocally,
    acceptKitLinkPreferenceChange: mocks.acceptKitLinkPreferenceChange,
  };
});

vi.mock("@/lib/cohort-updates-stop.server", () => ({
  acceptKitLinkCohortUpdatesStop: mocks.acceptKitLinkCohortUpdatesStop,
  readKnownOnNewsletter: mocks.readKnownOnNewsletter,
}));

import { unsubscribeAction } from "./actions";
import { CohortUnsubscribeForm } from "./cohort-unsubscribe-form";
import Unsubscribed from "./page";
import { UnsubscribeForm } from "./unsubscribe-form";

const identity = { ck_subscriber_id: "123", sh_kit: "abc" };

const render = (params: Record<string, string>) =>
  Unsubscribed({ searchParams: Promise.resolve(params) });

const findForm = (node: any, type: unknown = UnsubscribeForm): any => {
  if (!node || typeof node !== "object") return undefined;
  if (node.type === type) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findForm(child, type);
    if (found) return found;
  }
  return undefined;
};

function expectNoWrites() {
  expect(mocks.acceptKitLinkPreferenceChange).not.toHaveBeenCalled();
  expect(mocks.acceptKitLinkCohortUpdatesStop).not.toHaveBeenCalled();
}

describe("/unsubscribed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "verified",
    });
    mocks.acceptKitLinkPreferenceChange.mockResolvedValue({
      status: "accepted",
    });
  });

  it.each(["cohorts", "cohort-004", "ohort-004"])(
    "%s asks about cohort mail and writes nothing",
    async (preference) => {
      mocks.readKnownOnNewsletter.mockResolvedValue(true);
      const result = await render({ preference, ...identity });

      expectNoWrites();
      expect(findForm(result)).toBeUndefined();
      expect(findForm(result, CohortUnsubscribeForm)?.props).toMatchObject({
        hiddenFields: { preference: "cohorts", ...identity },
        onNewsletter: true,
      });
      expect(mocks.log.warn).not.toHaveBeenCalled();
    },
  );

  it("a cohort link that doesn't say who it is for offers the sign-in link", async () => {
    const result = await render({ preference: "ohort-004", userId: "u1" });

    expectNoWrites();
    expect(findForm(result, CohortUnsubscribeForm)).toBeUndefined();
    expect(renderToStaticMarkup(result)).toContain(
      '<a href="/preferences">Sign in to manage your email preferences</a>',
    );
  });

  it("an unknown preference makes no write, logs it, and offers preferences", async () => {
    const result = (await render({ preference: "foo", ...identity })) as any;
    const local = (await render({ preference: "foo", userId: "u1" })) as any;

    expectNoWrites();
    expect(mocks.log.warn).toHaveBeenCalledWith(
      "email-preferences.unknown_preference",
      expect.objectContaining({ preference: "foo" }),
    );
    expect(result.props.managePreferencesHref).toBe(
      "/preferences?ck_subscriber_id=123&sh_kit=abc",
    );
    expect(local.props.managePreferencesHref).toBe("/preferences");
  });

  it("truncates a long unknown preference in the log", async () => {
    await render({ preference: "x".repeat(500), ...identity });

    expectNoWrites();
    expect(mocks.log.warn).toHaveBeenCalledWith(
      "email-preferences.unknown_preference",
      expect.objectContaining({ preference: "x".repeat(100) }),
    );
  });

  it("GET with a valid Kit identity writes nothing and renders the confirm form", async () => {
    const result = await render({ preference: "newsletter", ...identity });

    expectNoWrites();
    expect(mocks.verifyKitPreferenceLinkLocally).toHaveBeenCalledTimes(1);
    const form = findForm(result);
    expect(form?.props.hiddenFields).toEqual({
      preference: "newsletter",
      ck_subscriber_id: "123",
      sh_kit: "abc",
    });
    expect(form?.props.managePreferencesHref).toBe(
      "/preferences?ck_subscriber_id=123&sh_kit=abc",
    );
  });

  it.each<Record<string, string>>([
    { userId: "u1" },
    { ck_subscriber_id: "123" },
    { sh_kit: "abc" },
    {},
  ])("GET without a complete Kit pair offers the sign-in link (%j)", async (params) => {
    const result = await render(params);

    expectNoWrites();
    expect(mocks.verifyKitPreferenceLinkLocally).not.toHaveBeenCalled();
    expect(findForm(result)).toBeUndefined();
    expect(renderToStaticMarkup(result)).toContain(
      '<a href="/preferences">Sign in to manage your email preferences</a>',
    );
  });

  it("GET redirects home on a bad Kit signature, with no writes", async () => {
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "invalid",
      reason: "hash-mismatch",
    });
    await expect(
      render({ preference: "newsletter", ...identity }),
    ).rejects.toThrow("redirect:/");
    expectNoWrites();
  });
});

describe("unsubscribeAction (POST)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "verified",
    });
    mocks.acceptKitLinkPreferenceChange.mockResolvedValue({
      status: "accepted",
    });
  });

  const post = (fields: Record<string, string>) => {
    const formData = new FormData();
    for (const [k, v] of Object.entries(fields)) formData.set(k, v);
    return unsubscribeAction({ status: "idle" }, formData);
  };

  it("accepts the opt-out for a valid Kit identity", async () => {
    const state = await post({ preference: "newsletter", ...identity });

    expect(state).toEqual({ status: "done", stopped: "all-marketing" });
    expect(mocks.verifyKitPreferenceLinkLocally).toHaveBeenCalledTimes(1);
    expect(mocks.acceptKitLinkPreferenceChange).toHaveBeenCalledWith(
      expect.objectContaining({ subscriberId: "123", subscribed: false }),
    );
  });

  it.each<Record<string, string>>([
    { userId: "u1" },
    { ck_subscriber_id: "123" },
    { sh_kit: "abc" },
    {},
  ])("redirects to preferences and writes nothing without a complete Kit pair (%j)", async (fields) => {
    await expect(post(fields)).rejects.toThrow(/^redirect:\/preferences$/);
    expectNoWrites();
    expect(mocks.verifyKitPreferenceLinkLocally).not.toHaveBeenCalled();
  });

  it.each(["cohorts", "cohort-004", "ohort-004"])(
    "%s stops cohort mail and nothing else",
    async (preference) => {
      mocks.acceptKitLinkCohortUpdatesStop.mockResolvedValue({
        status: "accepted",
      });
      for (const stop of [undefined, "", "cohorts", "ALL-MARKETING"]) {
        const state = await post({
          preference,
          ...identity,
          ...(stop === undefined ? {} : { stop }),
        });
        expect(state).toEqual({ status: "done", stopped: "cohort-updates" });
      }
      expect(mocks.acceptKitLinkCohortUpdatesStop).toHaveBeenCalledTimes(4);
      expect(mocks.acceptKitLinkCohortUpdatesStop).toHaveBeenCalledWith({
        verification: { status: "verified" },
        subscriberId: "123",
        shKit: "abc",
      });
      expect(mocks.acceptKitLinkPreferenceChange).not.toHaveBeenCalled();
    },
  );

  it("the second button on a cohort link stops all marketing mail", async () => {
    const state = await post({
      preference: "cohorts",
      ...identity,
      stop: "all-marketing",
    });

    expect(state).toEqual({ status: "done", stopped: "all-marketing" });
    expect(mocks.acceptKitLinkPreferenceChange).toHaveBeenCalledWith(
      expect.objectContaining({
        subscribed: false,
        preference: expect.objectContaining({ key: "newsletter" }),
      }),
    );
    expect(mocks.acceptKitLinkCohortUpdatesStop).not.toHaveBeenCalled();
  });

  it("redirects home when a cohort press has a bad signature", async () => {
    mocks.acceptKitLinkCohortUpdatesStop.mockResolvedValue({
      status: "rejected",
    });
    await expect(post({ preference: "cohorts", ...identity })).rejects.toThrow(
      /^redirect:\/$/,
    );
    expect(mocks.acceptKitLinkPreferenceChange).not.toHaveBeenCalled();
  });

  it.each(["foo", "cohort-005"])(
    "redirects home and writes nothing for the %s preference",
    async (preference) => {
      await expect(post({ preference, ...identity })).rejects.toThrow(
        /^redirect:\/$/,
      );
      await expect(post({ preference, userId: "u1" })).rejects.toThrow(
        /^redirect:\/$/,
      );
      expectNoWrites();
      expect(mocks.verifyKitPreferenceLinkLocally).not.toHaveBeenCalled();
    },
  );

  it("redirects home on a bad Kit signature, with no writes", async () => {
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "invalid",
      reason: "hash-mismatch",
    });
    mocks.acceptKitLinkPreferenceChange.mockResolvedValue({
      status: "rejected",
      reason: "invalid-link",
    });
    await expect(
      post({ preference: "newsletter", ...identity }),
    ).rejects.toThrow(/^redirect:\/$/);
  });
});
