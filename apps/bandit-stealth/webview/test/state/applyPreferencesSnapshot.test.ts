import { describe, expect, it, vi } from "vitest";
import { applyPreferencesSnapshot } from "../../src/state/applyPreferencesSnapshot";
import type { WebviewState } from "../../src/types/webview";

const makeDeps = () => ({
  setPlanArtifactsEnabled: vi.fn(),
  setFeedbackPromptEnabled: vi.fn(),
  setToolUseEnabled: vi.fn(),
  setCreateBranchBeforeRun: vi.fn(),
  setAutoApproveEdits: vi.fn(),
  setPermissionMode: vi.fn(),
  setPermissionMaxMode: vi.fn(),
  setAutoContextEnabled: vi.fn(),
  setDeveloperMode: vi.fn(),
  setSkipValidationInDev: vi.fn()
});

const baseState = {
  messages: [],
  hasApiKey: false,
  hasStoredApiKey: false,
  requiresApiKey: false,
  isBusy: false,
  provider: "bandit",
  model: "bandit-core-1",
  mode: "ask",
  history: [],
  hasArchivedConversations: false,
  showHistory: false,
  allowImageUploads: false,
  showIntentChips: false,
  feedbackEnabled: false,
  contextUsage: null
} as WebviewState;

describe("applyPreferencesSnapshot", () => {
  it("feedback prompt is forced false regardless of the persisted value — the toggle was removed in Apr 2026 and the webview no longer exposes a way to flip it back on", () => {
    const deps = makeDeps();
    applyPreferencesSnapshot(
      { ...baseState, feedbackEnabled: true } as WebviewState,
      deps
    );
    expect(deps.setFeedbackPromptEnabled).toHaveBeenCalledWith(false);
  });

  it("debugEmitPlanJson defaults to ENABLED when omitted — only an explicit `false` turns plan artifacts off", () => {
    const deps = makeDeps();
    applyPreferencesSnapshot(baseState, deps);
    expect(deps.setPlanArtifactsEnabled).toHaveBeenCalledWith(true);

    applyPreferencesSnapshot({ ...baseState, debugEmitPlanJson: false }, deps);
    expect(deps.setPlanArtifactsEnabled).toHaveBeenLastCalledWith(false);

    applyPreferencesSnapshot({ ...baseState, debugEmitPlanJson: true }, deps);
    expect(deps.setPlanArtifactsEnabled).toHaveBeenLastCalledWith(true);
  });

  it("autoContextEnabled is only applied when explicitly boolean so an undefined field preserves the user's local setting", () => {
    const deps = makeDeps();
    applyPreferencesSnapshot(baseState, deps);
    expect(deps.setAutoContextEnabled).not.toHaveBeenCalled();

    applyPreferencesSnapshot({ ...baseState, autoContextEnabled: true }, deps);
    expect(deps.setAutoContextEnabled).toHaveBeenCalledWith(true);
  });

  it("boolean toggles use strict-true equality so non-bool truthy values do NOT flip them on", () => {
    const deps = makeDeps();
    applyPreferencesSnapshot(
      {
        ...baseState,
        enableToolUse: "true" as unknown as boolean,
        createBranchBeforeRun: "yes" as unknown as boolean,
        autoApproveEdits: 1 as unknown as boolean
      },
      deps
    );
    expect(deps.setToolUseEnabled).toHaveBeenCalledWith(false);
    expect(deps.setCreateBranchBeforeRun).toHaveBeenCalledWith(false);
    expect(deps.setAutoApproveEdits).toHaveBeenCalledWith(false);
  });

  it("permissionMode mirrors the snapshot and defaults to 'auto' (the product default since 2026-12-18) when omitted", () => {
    const deps = makeDeps();
    applyPreferencesSnapshot(baseState, deps);
    expect(deps.setPermissionMode).toHaveBeenCalledWith("auto");

    applyPreferencesSnapshot({ ...baseState, permissionMode: "plan" }, deps);
    expect(deps.setPermissionMode).toHaveBeenLastCalledWith("plan");

    applyPreferencesSnapshot({ ...baseState, permissionMode: "auto" }, deps);
    expect(deps.setPermissionMode).toHaveBeenLastCalledWith("auto");
  });

  it("permissionMaxMode mirrors the managed ceiling, undefined when there is none", () => {
    const deps = makeDeps();
    applyPreferencesSnapshot(baseState, deps);
    expect(deps.setPermissionMaxMode).toHaveBeenCalledWith(undefined);

    applyPreferencesSnapshot({ ...baseState, permissionMaxMode: "ask" }, deps);
    expect(deps.setPermissionMaxMode).toHaveBeenLastCalledWith("ask");
  });
});
