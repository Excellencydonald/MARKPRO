
"use client";

import { useEffect, useState } from "react";
import { db, type Exam, type Script } from "@/lib/db";
import { recognizeAnswerSheet } from "@/lib/recognition";
import {
  LayoutDashboard,
  ClipboardList,
  ScanLine,
  BarChart3,
  Settings,
  Plus,
  Upload,
  FileSpreadsheet,
  Trash2,
  RefreshCw,
  CheckCircle2
} from "lucide-react";
import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";

type View = "dashboard" | "exams" | "marking" | "results" | "settings";

const LETTERS = "ABCDEFGHIJ".split("");
const blankExam = {
  title: "",
  subject: "",
  className: "",
  questionCount: 40,
  optionCount: 4
};

export default function Home() {
  const [view, setView] = useState<View>("dashboard");
  const [exams, setExams] = useState<Exam[]>([]);
  const [scripts, setScripts] = useState<Script[]>([]);
  const [selectedExam, setSelectedExam] = useState<number | "">("");
  const [form, setForm] = useState(blankExam);
  const [keyAnswers, setKeyAnswers] = useState<string[]>(Array(40).fill(""));
  const [files, setFiles] = useState<File[]>([]);
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("");
  const [ready, setReady] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState("");

  const refresh = async () => {
    const [e, s] = await Promise.all([
      db.exams.orderBy("createdAt").reverse().toArray(),
      db.scripts.orderBy("createdAt").reverse().toArray()
    ]);

    setExams(e);
    setScripts(s);
    setReady(true);

    if (!selectedExam && e.length) {
      setSelectedExam(e[0].id!);
      setKeyAnswers(e[0].answerKey);
    }
  };

  useEffect(() => {
    refresh().catch(() =>
      setMessage("Could not open local database. Try a current version of Chrome or Edge.")
    );
  }, []);

  const activeExam = exams.find(e => e.id === selectedExam);
  const marked = scripts.filter(s => s.status === "marked");

  const average = marked.length
    ? Math.round(marked.reduce((n, s) => n + s.score, 0) / marked.length)
    : 0;

  const nav = [
    ["dashboard", "Overview", LayoutDashboard],
    ["exams", "Examinations", ClipboardList],
    ["marking", "Bulk marking", ScanLine],
    ["results", "Results", BarChart3],
    ["settings", "Settings", Settings]
  ] as const;

  const createExam = async () => {
    if (!form.title.trim() || !form.subject.trim() || !form.className.trim()) {
      setMessage("Enter the examination title, subject and class.");
      return;
    }

    const count = Math.max(1, Math.min(300, Number(form.questionCount) || 40));
    const opts = LETTERS.slice(0, Math.max(2, Math.min(10, form.optionCount)));
    const answers = Array(count).fill("");

    const id = await db.exams.add({
      title: form.title.trim(),
      subject: form.subject.trim(),
      className: form.className.trim(),
      questionCount: count,
      options: opts,
      answerKey: answers,
      createdAt: new Date().toISOString()
    });

    setKeyAnswers(answers);
    setSelectedExam(id);
    setForm(blankExam);
    await refresh();
    setView("exams");
    setMessage("Examination created. Add its marking guide below.");
  };

  const saveKey = async () => {
    if (!activeExam) return;

    await db.exams.update(activeExam.id!, {
      answerKey: keyAnswers
    });

    await refresh();
    setMessage("Marking guide saved.");
  };

  const changeCount = (n: number) => {
    const count = Math.max(1, Math.min(300, n || 1));

    setForm({ ...form, questionCount: count });
    setKeyAnswers(Array(count).fill(""));
  };

  const addFiles = (list: FileList | null) => {
    if (!list) return;

    const accepted = Array.from(list).filter(
      f => f.type.startsWith("image/") || f.type === "application/pdf"
    );

    setFiles(old => [...old, ...accepted]);

    if (accepted.length !== list.length) {
      setMessage("Some files were skipped. Upload images or PDFs only.");
    }
  };

  // OCR processing and bulk import.
  const processBatch = async () => {
    if (!activeExam) {
      setMessage("Create or select an examination first.");
      return;
    }

    if (!files.length) {
      setMessage("Choose one or more answer-sheet images or PDFs.");
      return;
    }

    setIsProcessing(true);
    setProgress("Preparing recognition...");
    setMessage("");

    const newRows: Script[] = [];
    let totalDetected = 0;
    let imageCount = 0;
    let pdfCount = 0;
    let failedCount = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];

        setProgress(
          `Processing ${i + 1} of ${files.length}: ${file.name}`
        );

        let answers = Array(activeExam.questionCount).fill("");
        let ocrText = "";
        let ocrNote = "";

        if (file.type.startsWith("image/")) {
          imageCount++;

          try {
            const result = await recognizeAnswerSheet(
              file,
              activeExam.questionCount,
              activeExam.options
            );

            answers = result.answers;
            ocrText = result.text || "";
            ocrNote = result.note || "";
            totalDetected += result.recognized;
          } catch (error) {
            console.error("MARKPRO OCR error:", error);
            ocrNote = error instanceof Error
              ? error.message
              : "OCR processing failed.";
            failedCount++;
          }
        } else {
          pdfCount++;
          ocrNote = "PDF files are saved for manual review in this version.";
        }

        newRows.push({
          examId: activeExam.id!,
          studentName: "",
          studentId: "",
          fileName: file.name,
          fileType: file.type,
          fileData: file,
          answers,
          ocrText,
          ocrNote,
          score: 0,
          correct: 0,
          wrong: 0,
          blank: activeExam.questionCount,
          status: "review",
          createdAt: new Date().toISOString()
        });
      }

      await db.scripts.bulkAdd(newRows);

      setFiles([]);
      await refresh();
      setView("results");

      setMessage(
        `Added ${newRows.length} file(s). OCR detected ${totalDetected} answer(s) across ${imageCount} image(s). ${pdfCount} PDF(s) need manual review. ${failedCount ? `${failedCount} image(s) could not be processed.` : ""} Please verify every answer.`
      );
    } catch (error) {
      console.error(error);
      setMessage("Something went wrong while processing the batch.");
    } finally {
      setIsProcessing(false);
      setProgress("");
    }
  };

  const updateScript = async (script: Script, patch: Partial<Script>) => {
    await db.scripts.update(script.id!, patch);
    await refresh();
  };

  const finalizeScript = async (
    script: Script,
    answers: string[],
    name: string,
    sid: string
  ) => {
    const key = exams.find(e => e.id === script.examId)?.answerKey || [];

    let correct = 0;
    let wrong = 0;
    let blank = 0;

    answers.forEach((answer, i) => {
      if (!answer) blank++;
      else if (answer === key[i]) correct++;
      else wrong++;
    });

    await updateScript(script, {
      answers,
      studentName: name,
      studentId: sid,
      correct,
      wrong,
      blank,
      score: correct,
      status: "marked"
    });
  };

  const deleteScript = async (id: number) => {
    await db.scripts.delete(id);
    await refresh();
  };

  const exportExcel = () => {
    const rows = scripts.map(s => ({
      Student: s.studentName || "Not identified",
      Student_ID: s.studentId,
      File: s.fileName,
      Exam: exams.find(e => e.id === s.examId)?.title || "",
      Correct: s.correct,
      Wrong: s.wrong,
      Blank: s.blank,
      Score: s.score,
      Total: exams.find(e => e.id === s.examId)?.questionCount || 0,
      Status: s.status
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();

    XLSX.utils.book_append_sheet(wb, ws, "MARKPRO Results");
    XLSX.writeFile(wb, "MARKPRO-results.xlsx");
  };

  const exportPdf = () => {
    const doc = new jsPDF();

    doc.setFontSize(18);
    doc.text("MARKPRO — Examination Results", 14, 18);
    doc.setFontSize(10);

    let y = 30;

    scripts.forEach(s => {
      const exam = exams.find(e => e.id === s.examId);
      const line = `${s.studentName || s.fileName} | ${s.score}/${exam?.questionCount || 0} | ${s.status}`;

      if (y > 280) {
        doc.addPage();
        y = 18;
      }

      doc.text(line, 14, y);
      y += 8;
    });

    doc.save("MARKPRO-results.pdf");
  };

  const filteredScripts = scripts.filter(
    s =>
      !filter ||
      (s.studentName + " " + s.fileName + " " + s.studentId)
        .toLowerCase()
        .includes(filter.toLowerCase())
  );

  if (!ready) {
    return <main className="main"><p>Loading MARKPRO local workspace…</p></main>;
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">MARK<span>PRO</span></div>
        <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>
          EXAMINATION MARKING SYSTEM
        </div>

        <nav className="nav">
          {nav.map(([id, label, Icon]) => (
            <button
              key={id}
              className={view === id ? "active" : ""}
              onClick={() => setView(id)}
            >
              <span className="row"><Icon size={17} />{label}</span>
            </button>
          ))}
        </nav>

        <div className="notice" style={{ marginTop: 28 }}>
          Offline-first workspace. Records are saved in this browser on this device.
        </div>
      </aside>

      <main className="main">
        <header className="top">
          <div>
            <div className="muted" style={{ fontSize: 13 }}>MARKPRO WORKSPACE</div>
            <h1 style={{ fontSize: 27, margin: "7px 0" }}>
              {nav.find(n => n[0] === view)?.[1]}
            </h1>
            <div className="muted" style={{ fontSize: 13 }}>
              Manage examinations, batches and student results.
            </div>
          </div>

          <div className="row">
            <span className="pill">Local mode</span>
            <button className="btn secondary" onClick={() => refresh()}>
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        </header>

        {message && (
          <div className="good" style={{ marginBottom: 16 }}>
            {message}
            <button
              onClick={() => setMessage("")}
              style={{ float: "right", background: "none", border: 0, color: "inherit" }}
            >
              Dismiss
            </button>
          </div>
        )}

        <section className={`section ${view === "dashboard" ? "show" : ""}`}>
          <div className="grid">
            <div className="card">
              <div className="muted">Examinations</div>
              <div className="stat">{exams.length}</div>
              <div className="muted">Created locally</div>
            </div>

            <div className="card">
              <div className="muted">Uploaded scripts</div>
              <div className="stat">{scripts.length}</div>
              <div className="muted">Across all batches</div>
            </div>

            <div className="card">
              <div className="muted">Marked scripts</div>
              <div className="stat">{marked.length}</div>
              <div className="muted">Finalized results</div>
            </div>

            <div className="card">
              <div className="muted">Average score</div>
              <div className="stat">{average}%</div>
              <div className="muted">Average percentage</div>
            </div>
          </div>

          <div className="two">
            <div className="card">
              <h3>Recent answer sheets</h3>
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr><th>Student / File</th><th>Score</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {scripts.slice(0, 6).map(s => (
                      <tr key={s.id}>
                        <td>{s.studentName || s.fileName}</td>
                        <td>{s.status === "marked" ? `${s.score}/${exams.find(e => e.id === s.examId)?.questionCount || 0}` : "—"}</td>
                        <td>
                          <span className={`pill ${s.status === "review" ? "warn" : ""}`}>
                            {s.status === "marked" ? "Marked" : "Review"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!scripts.length && <div className="empty">No answer sheets uploaded yet.</div>}
              </div>
            </div>

            <div className="card">
              <h3>Quick actions</h3>
              <div className="field">
                <button className="btn" onClick={() => setView("exams")}>
                  <Plus size={16} /> Create examination
                </button>
              </div>
              <div className="field">
                <button className="btn secondary" onClick={() => setView("marking")}>
                  <Upload size={16} /> Upload answer sheets
                </button>
              </div>
              <div className="notice">
                Image uploads now attempt OCR. Detected answers must be checked by a teacher before marking.
              </div>
            </div>
          </div>
        </section>

        <section className={`section ${view === "exams" ? "show" : ""}`}>
          <div className="two">
            <div className="card">
              <h3>Create examination</h3>

              <div className="field">
                <label>Examination title</label>
                <input
                  value={form.title}
                  onChange={e => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g. First Term Examination"
                />
              </div>

              <div className="cards2">
                <div className="field">
                  <label>Subject</label>
                  <input
                    value={form.subject}
                    onChange={e => setForm({ ...form, subject: e.target.value })}
                    placeholder="Mathematics"
                  />
                </div>
                <div className="field">
                  <label>Class</label>
                  <input
                    value={form.className}
                    onChange={e => setForm({ ...form, className: e.target.value })}
                    placeholder="SS2"
                  />
                </div>
              </div>

              <div className="cards2">
                <div className="field">
                  <label>Number of questions</label>
                  <input
                    type="number"
                    min="1"
                    max="300"
                    value={form.questionCount}
                    onChange={e => changeCount(Number(e.target.value))}
                  />
                </div>

                <div className="field">
                  <label>Answer options</label>
                  <select
                    value={form.optionCount}
                    onChange={e => setForm({ ...form, optionCount: Number(e.target.value) })}
                  >
                    {[4, 5, 6, 7, 8, 9, 10].map(n => (
                      <option key={n} value={n}>{LETTERS.slice(0, n).join(", ")}</option>
                    ))}
                  </select>
                </div>
              </div>

              <button className="btn" onClick={createExam}>
                <Plus size={16} /> Create examination
              </button>
            </div>

            <div className="card">
              <h3>Existing examinations</h3>
              {exams.length ? exams.map(e => (
                <div className="fileitem" key={e.id}>
                  <div>
                    <b>{e.title}</b>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {e.subject} · {e.className} · {e.questionCount} questions
                    </div>
                  </div>
                  <button
                    className="btn secondary"
                    onClick={() => {
                      setSelectedExam(e.id!);
                      setKeyAnswers(e.answerKey);
                    }}
                  >
                    Select
                  </button>
                </div>
              )) : <div className="empty">No examinations created.</div>}
            </div>
          </div>

          {activeExam && (
            <div className="card" style={{ marginTop: 16 }}>
              <div className="top">
                <div>
                  <h3>Marking guide</h3>
                  <div className="muted">{activeExam.title} · {activeExam.questionCount} questions</div>
                </div>
                <button className="btn" onClick={saveKey}>Save marking guide</button>
              </div>

              <div className="answergrid">
                {Array.from({ length: activeExam.questionCount }, (_, i) => (
                  <div className="field" key={i}>
                    <label>Q{i + 1}</label>
                    <select
                      value={keyAnswers[i] || ""}
                      onChange={e => setKeyAnswers(old => old.map((v, j) => j === i ? e.target.value : v))}
                    >
                      <option value="">—</option>
                      {activeExam.options.map(o => <option key={o}>{o}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className={`section ${view === "marking" ? "show" : ""}`}>
          <div className="card">
            <h3>Bulk upload answer sheets</h3>

            <div className="field">
              <label>Select examination</label>
              <select
                value={selectedExam}
                onChange={e => {
                  const id = Number(e.target.value);
                  setSelectedExam(id);
                  setKeyAnswers(exams.find(x => x.id === id)?.answerKey || []);
                }}
              >
                <option value="">Choose an examination</option>
                {exams.map(e => (
                  <option key={e.id} value={e.id}>
                    {e.title} — {e.subject} ({e.className})
                  </option>
                ))}
              </select>
            </div>

            <div className="notice">
              Upload image files from your gallery. MARKPRO will attempt to read numbered answers and clean one-letter-per-line lists. PDFs are saved for manual review in this version. OCR suggestions are not guaranteed to be correct.
            </div>

            <div className="field">
              <label>Choose multiple files</label>
              <input
                type="file"
                accept="image/*,application/pdf"
                multiple
                onChange={e => addFiles(e.target.files)}
                disabled={isProcessing}
              />
            </div>

            <div className="row">
              <button
                className="btn"
                onClick={processBatch}
                disabled={!files.length || !selectedExam || isProcessing}
              >
                <Upload size={16} />
                {isProcessing ? "Processing..." : `Process ${files.length} file(s)`}
              </button>

              <button
                className="btn secondary"
                onClick={() => setFiles([])}
                disabled={isProcessing}
              >
                Clear selection
              </button>
            </div>

            {progress && (
              <div className="notice" style={{ marginTop: 14 }}>
                {progress}
              </div>
            )}

            <div className="filelist">
              {files.map((f, i) => (
                <div className="fileitem" key={`${f.name}-${i}`}>
                  <span>{f.name}</span>
                  <span className="muted">{Math.round(f.size / 1024)} KB</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className={`section ${view === "results" ? "show" : ""}`}>
          <div className="card">
            <div className="top">
              <div>
                <h3>Results & review queue</h3>
                <div className="muted">
                  Check detected answers before finalizing each student's score.
                </div>
              </div>

              <div className="row">
                <button className="btn secondary" onClick={exportExcel}>
                  <FileSpreadsheet size={15} /> Excel
                </button>
                <button className="btn secondary" onClick={exportPdf}>PDF</button>
              </div>
            </div>

            <div className="field">
              <label>Search students or files</label>
              <input
                value={filter}
                onChange={e => setFilter(e.target.value)}
                placeholder="Search by student name, ID or filename"
              />
            </div>

            {!filteredScripts.length
              ? <div className="empty">No answer sheets in the workspace.</div>
              : filteredScripts.map(s => (
                <ScriptReview
                  key={s.id}
                  script={s}
                  exam={exams.find(e => e.id === s.examId)}
                  onSave={finalizeScript}
                  onDelete={deleteScript}
                />
              ))}
          </div>
        </section>

        <section className={`section ${view === "settings" ? "show" : ""}`}>
          <div className="card">
            <h3>Workspace settings</h3>
            <p className="muted">
              MARKPRO stores data in this browser using IndexedDB. No account, external API or server is configured in this build.
            </p>

            <div className="notice">
              Browser storage can be cleared by the browser or user. Export results regularly and keep original answer-sheet files backed up. This build does not synchronize data between devices.
            </div>

            <div className="field">
              <button
                className="btn secondary"
                onClick={async () => {
                  if (confirm("Delete all local examinations and answer sheets from this browser? This cannot be undone.")) {
                    await db.transaction("rw", db.exams, db.scripts, async () => {
                      await db.exams.clear();
                      await db.scripts.clear();
                    });
                    setSelectedExam("");
                    setKeyAnswers(Array(40).fill(""));
                    await refresh();
                    setMessage("Local workspace cleared.");
                  }
                }}
              >
                <Trash2 size={16} /> Clear local workspace
              </button>
            </div>
          </div>
        </section>

        <footer className="muted" style={{ fontSize: 12, marginTop: 30 }}>
          MARKPRO · Local-first build · Data remains in this browser
        </footer>
      </main>
    </div>
  );
}

function ScriptReview({
  script,
  exam,
  onSave,
  onDelete
}: {
  script: Script;
  exam?: Exam;
  onSave: (s: Script, a: string[], n: string, id: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}) {
  const [answers, setAnswers] = useState(script.answers);
  const [name, setName] = useState(script.studentName);
  const [sid, setSid] = useState(script.studentId);
  const [expanded, setExpanded] = useState(script.status === "review");
  const [saving, setSaving] = useState(false);

  const opts = exam?.options || LETTERS.slice(0, 4);

  const preview = script.fileType.startsWith("image/")
    ? URL.createObjectURL(script.fileData)
    : "";

  useEffect(() => {
    setAnswers(script.answers);
    setName(script.studentName);
    setSid(script.studentId);
  }, [script]);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  const detectedCount = answers.filter(Boolean).length;

  return (
    <div style={{
      border: "1px solid #2a3b59",
      borderRadius: 12,
      padding: 14,
      marginTop: 12
    }}>
      <div className="top" style={{ marginBottom: 10 }}>
        <div>
          <b>{name || script.fileName}</b>
          <div className="muted" style={{ fontSize: 12 }}>
            {exam?.title || "Unknown exam"} · {script.fileName}
          </div>
          <span className={`pill ${script.status === "review" ? "warn" : ""}`}>
            {script.status === "marked" ? "Marked" : "Needs review"}
          </span>
        </div>

        <div className="row">
          <button
            className="btn secondary"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Collapse" : "Review answers"}
          </button>

          <button
            className="btn secondary"
            onClick={() => script.id && onDelete(script.id)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {expanded && (
        <>
          <div className="cards2">
            <div className="field">
              <label>Student name</label>
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="Enter student name"
              />
            </div>

            <div className="field">
              <label>Student ID / Number</label>
              <input
                value={sid}
                onChange={e => setSid(e.target.value)}
                placeholder="Optional"
              />
            </div>
          </div>

          {preview && (
            <img
              src={preview}
              alt="Uploaded answer sheet preview"
              style={{
                maxWidth: "100%",
                maxHeight: 320,
                objectFit: "contain",
                borderRadius: 8,
                margin: "8px 0"
              }}
            />
          )}

          <div className="notice" style={{ margin: "10px 0" }}>
            OCR suggestions currently filled: {detectedCount} of {exam?.questionCount || answers.length}.
            Check the original image and correct any mistakes. These are suggestions, not confirmed answers.
          </div>

          {script.ocrNote && (
            <p style={{ marginTop: 8 }}>{script.ocrNote}</p>
          )}

          {script.fileType.startsWith("image/") && (
            <details style={{
              margin: "10px 0",
              padding: 10,
              border: "1px solid #2a3b59",
              borderRadius: 8
            }}>
              <summary style={{ cursor: "pointer", fontWeight: 600 }}>
                View raw OCR text (diagnostic)
              </summary>

              <pre style={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                fontSize: 12,
                marginTop: 10,
                color: "#cbd5e1"
              }}>
                {script.ocrText?.trim() || "The OCR engine returned no readable text for this image."}
              </pre>
            </details>
          )}

          <div className="answergrid">
            {Array.from(
              { length: exam?.questionCount || script.answers.length },
              (_, i) => (
                <div className="field" key={i}>
                  <label>Q{i + 1}</label>
                  <select
                    value={answers[i] || ""}
                    onChange={e =>
                      setAnswers(old =>
                        old.map((v, j) => j === i ? e.target.value : v)
                      )
                    }
                  >
                    <option value="">Blank</option>
                    {opts.map(o => <option key={o}>{o}</option>)}
                  </select>
                </div>
              )
            )}
          </div>

          <button
            className="btn"
            disabled={saving || !exam}
            onClick={async () => {
              setSaving(true);

              try {
                await onSave(script, answers, name, sid);
                setExpanded(false);
              } finally {
                setSaving(false);
              }
            }}
          >
            <CheckCircle2 size={16} />
            {saving ? "Saving..." : "Confirm answers & calculate score"}
          </button>
        </>
      )}
    </div>
  );
}
