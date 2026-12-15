
import Dexie, { type Table } from "dexie";

export type Exam = {
  id?: number;
  title: string;
  subject: string;
  className: string;
  questionCount: number;
  options: string[];
  answerKey: string[];
  createdAt: string;
};

export type Script = {
  id?: number;
  examId: number;
  studentName: string;
  studentId: string;
  fileName: string;
  fileType: string;
  fileData: Blob;
  answers: string[];
  ocrText?: string;
  ocrNote?: string;
  score: number;
  correct: number;
  wrong: number;
  blank: number;
  status: "review" | "marked";
  createdAt: string;
};

class MarkproDB extends Dexie {
  exams!: Table<Exam, number>;
  scripts!: Table<Script, number>;

  constructor() {
    super("MARKPRO_LOCAL_DB");

    this.version(1).stores({
      exams: "++id, title, subject, className, createdAt",
      scripts: "++id, examId, studentId, studentName, status, createdAt"
    });
  }
}

export const db = new MarkproDB();
