import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiStudio } from "@/components/ai-studio";
import { callAiApi, uploadAiReference } from "@/lib/ai-studio-client";

vi.mock("@/lib/ai-studio-client", () => ({ callAiApi: vi.fn(), uploadAiReference: vi.fn() }));
const org = "4adcfdc8-2bc1-415a-99b5-03e88b4396b4";
const media = { id: "88888888-8888-4888-8888-888888888888", media_type: "image", mime_type: "image/png", file_name: "reference.png", size_bytes: 100 };
const model = { id: "m1", name: "Seedance", description: "Video", generationType: "video", generationMode: "text-to-video", endpointPath: "bytedance/seedance-2.0/text-to-video", priced: true, fixedFrom: null, verified: "documented", paramsSchema: [{ key: "duration", label: "Duration", type: "number", default: 5 }], referenceSettings: { enabled: true, image: true, video: true, audio: true, maxCount: 15, formats: ["image/png", "video/mp4", "audio/mpeg"] } };
function open(models = [model]) {
  vi.mocked(callAiApi).mockImplementation(async (action) => {
    if (action === "studio-state") return { blocked: null, wallet: { total: 1000 }, subscription: {}, models } as never;
    if (action === "list-media") return { media: [media] } as never;
    if (action === "media-url") return { url: "https://private.test/image.png" } as never;
    if (action === "quote") return { priced: true, credits: 100, balance: 1000, sufficient: true, remainingAfter: 900 } as never;
    if (action === "generate") return { generation: { id: "g1" } } as never;
    if (action === "generation-status") return { generation: { id: "g1", status: "failed", modelName: "Seedance", errorMessage: "Provider rejected", creditsReserved: 100, creditsRefunded: 100 }, media: [] } as never;
    return {} as never;
  });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AiStudio organizationId={org} /></QueryClientProvider>);
}
async function videoTab() { fireEvent.mouseDown(await screen.findByRole("tab", { name: "Video generation" })); fireEvent.click(screen.getByRole("tab", { name: "Video generation" })); await screen.findByRole("button", { name: /^Reference-to-Video/ }); }

describe("shared video reference workflow", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.mocked(uploadAiReference).mockImplementation(async (_file, _org, _model, _mode, progress) => { progress(100); return media; }); });
  afterEach(cleanup);
  it("uploads privately, sends IDs and selected mode, and preserves edits on focus changes", async () => {
    open(); await videoTab();
    fireEvent.click(screen.getByRole("button", { name: "Reference-to-Video" }));
    const prompt = screen.getByRole("textbox", { name: /Prompt/ });
    fireEvent.change(prompt, { target: { value: "A cinematic test scene" } });
    fireEvent.change(screen.getByLabelText("Upload references", { selector: "input" }), { target: { files: [new File(["test"], "reference.png", { type: "image/png" })] } });
    await screen.findByRole("button", { name: "Remove reference.png" });
    fireEvent(window, new Event("blur")); fireEvent(document, new Event("visibilitychange")); fireEvent(window, new Event("focus"));
    expect(prompt).toHaveValue("A cinematic test scene");
    expect(uploadAiReference).toHaveBeenCalledWith(expect.any(File), org, "m1", "reference-to-video", expect.any(Function));
    fireEvent.click(screen.getByRole("button", { name: "Review cost" }));
    await screen.findByRole("button", { name: "Confirm and generate" });
    expect(callAiApi).toHaveBeenCalledWith("quote", expect.objectContaining({ videoMode: "reference-to-video", referenceIds: [media.id], params: {} }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and generate" }));
    await screen.findByText(/100 reserved · 100 refunded/);
    expect(callAiApi).toHaveBeenCalledWith("generate", expect.objectContaining({ confirmedCredits: 100, videoMode: "reference-to-video", referenceIds: [media.id] }));
  });
  it("allows library selection and removal without uploading again", async () => {
    open(); await videoTab(); fireEvent.click(screen.getByRole("button", { name: "Reference-to-Video" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose from media library" }));
    fireEvent.click(await screen.findByRole("button", { name: /^reference\.png$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove reference.png" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove reference.png" })).not.toBeInTheDocument());
    expect(uploadAiReference).not.toHaveBeenCalled();
  });
  it("does not offer unsupported multi-reference mode on Kling or disabled Seedance", async () => {
    open([{ ...model, endpointPath: "kling-video/v2.5-turbo/pro/image-to-video" }]); await videoTab();
    expect(screen.getByRole("button", { name: "Reference-to-Video (unavailable)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Text-to-Video (unavailable)" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Add Reference" })).not.toBeInTheDocument();
  });
  it("shows the mode selector above the prompt and an Add Reference button that opens the file picker", async () => {
    open(); await videoTab();
    const modeButton = screen.getByRole("button", { name: "Reference-to-Video" });
    expect(modeButton).toBeEnabled();
    expect(modeButton.compareDocumentPosition(screen.getByRole("textbox", { name: /Prompt/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add Reference" })).not.toBeInTheDocument();
    fireEvent.click(modeButton);
    const input = screen.getByLabelText("Upload references", { selector: "input" }) as HTMLInputElement;
    const picker = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "Add Reference" }));
    expect(picker).toHaveBeenCalled();
    expect(input.accept).toBe("image/png,video/mp4,audio/mpeg");
  });
});