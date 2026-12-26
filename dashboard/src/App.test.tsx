import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Diagnosis } from "./types";

const diagnosis = (over: Partial<Diagnosis> = {}): Diagnosis => ({
  id: "d1",
  repo: "example/widgets",
  runId: 42,
  runUrl: "https://github.com/example/widgets/actions/runs/42",
  workflow: "CI",
  failingJob: "test (node 20)",
  failingStep: "Run npm test",
  category: "test",
  rootCause: "total() applies the discount twice.",
  evidence: ["Expected: 90", "Received: 81"],
  suggestedFix: "Remove the second applyDiscount() call.",
  confidence: "high",
  relatedDiagnosisIds: [],
  createdAt: "2026-12-01T10:00:00Z",
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("App", () => {
  it("shows an empty state", async () => {
    fetchMock.mockResolvedValueOnce(json([]));
    render(<App />);
    expect(await screen.findByText(/No diagnoses yet/)).toBeInTheDocument();
  });

  it("lists diagnoses with their cause, fix and a link to the run", async () => {
    fetchMock.mockResolvedValueOnce(json([diagnosis()]));
    render(<App />);
    const card = await screen.findByRole("article");
    expect(within(card).getByText("total() applies the discount twice.")).toBeInTheDocument();
    expect(within(card).getByText(/Remove the second/)).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "run 42" })).toHaveAttribute("href", diagnosis().runUrl);
    expect(within(card).getByText("CI › test (node 20) › Run npm test")).toBeInTheDocument();
  });

  it("triages a run and puts the new diagnosis first", async () => {
    fetchMock.mockResolvedValueOnce(json([diagnosis()])).mockResolvedValueOnce(json(diagnosis({ id: "d2", runId: 43, rootCause: "Lockfile out of date." }), 201));
    render(<App />);
    await screen.findByRole("article");
    await userEvent.type(screen.getByLabelText(/Repository/), "example/widgets");
    await userEvent.type(screen.getByLabelText(/Run id/), "43");
    await userEvent.click(screen.getByRole("button", { name: "Triage" }));

    const cards = await screen.findAllByRole("article");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText("Lockfile out of date.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/triage", expect.objectContaining({ method: "POST", body: JSON.stringify({ repo: "example/widgets", runId: 43 }) }));
  });

  it("shows the server's error message", async () => {
    fetchMock.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ error: "That run is already being triaged" }, 409));
    render(<App />);
    await screen.findByText(/No diagnoses yet/);
    await userEvent.type(screen.getByLabelText(/Repository/), "example/widgets");
    await userEvent.click(screen.getByRole("button", { name: "Triage" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already being triaged");
  });

  it("records a down vote with a note, and shows the helpful rate", async () => {
    fetchMock
      .mockResolvedValueOnce(json([diagnosis()]))
      .mockResolvedValueOnce(json(diagnosis({ feedback: { vote: "down", note: "It was a timezone bug", at: "2026-12-02T00:00:00Z" } })));
    render(<App />);
    await screen.findByRole("article");
    await userEvent.click(screen.getByRole("button", { name: "Wrong" }));
    await userEvent.type(screen.getByLabelText(/What was the real cause/), "It was a timezone bug");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/Marked wrong: “It was a timezone bug”/)).toBeInTheDocument();
    expect(screen.getByText(/1 rated · 0% marked helpful/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/diagnoses/d1/feedback", expect.objectContaining({ body: JSON.stringify({ vote: "down", note: "It was a timezone bug" }) }));
  });

  it("filters by category", async () => {
    fetchMock.mockResolvedValueOnce(json([diagnosis(), diagnosis({ id: "d2", category: "lint", rootCause: "Unused import." })]));
    render(<App />);
    await screen.findAllByRole("article");
    await userEvent.selectOptions(screen.getByLabelText(/Category/), "lint");
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Unused import.")).toBeInTheDocument();
  });
});
