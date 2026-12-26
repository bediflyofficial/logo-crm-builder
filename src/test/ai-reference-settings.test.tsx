import { fireEvent, render, screen, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiReferenceSettings } from "@/components/ai-reference-settings";
import { callAiApi } from "@/lib/ai-studio-client";

vi.mock("@/lib/ai-studio-client", () => ({ callAiApi: vi.fn() }));
describe("Super Admin reference controls", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.mocked(callAiApi).mockResolvedValue({ ok: true }); });
  afterEach(cleanup);
  it("saves only reference capabilities with an explicit reason, never model pricing or plans", async () => {
    const initial = { enabled: true, image: true, video: true, audio: true, maxCount: 15, formats: ["image/png"] };
    render(<AiReferenceSettings modelId="model1" endpoint="bytedance/seedance-2.0/text-to-video" initial={initial} onSaved={() => {}} />);
    expect(screen.getByRole("button", { name: "Save reference settings" })).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: "Allow audio references" }));
    fireEvent.change(screen.getByLabelText("Maximum reference count"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Reason for reference settings change"), { target: { value: "Limit test references" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reference settings" }));
    await waitFor(() => expect(callAiApi).toHaveBeenCalledWith("admin-save-references", { modelId: "model1", settings: { ...initial, audio: false, maxCount: 3 }, reason: "Limit test references" }));
    expect(callAiApi).toHaveBeenCalledTimes(1);
  });
  it("does not allow unsupported capabilities on another model", () => {
    render(<AiReferenceSettings modelId="model1" endpoint="minimax/hailuo-2.3/standard/image-to-video" initial={{}} onSaved={() => {}} />);
    expect(screen.getByText(/does not document Reference-to-Video/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(callAiApi).not.toHaveBeenCalled();
  });
});