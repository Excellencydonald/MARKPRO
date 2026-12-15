
import { createWorker } from "tesseract.js";

export type RecognitionResult = {
  answers: string[];
  recognized: number;
  text: string;
  note: string;
};

export async function recognizeAnswerSheet(
  image: Blob,
  questionCount: number,
  options: string[]
): Promise<RecognitionResult> {
  const worker = await createWorker("eng");

  try {
    const result = await worker.recognize(image);
    const text = result.data.text || "";

    const answers = Array(questionCount).fill("");
    const allowed = new Set(
      options.map((option) => option.toUpperCase())
    );

    let recognized = 0;

    // First attempt: read numbered answers.
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim().toUpperCase();

      if (!line) continue;

      const match = line.match(
        /^\s*(\d{1,3})\s*[.)\-:]?\s*([A-J])\b/
      );

      if (!match) continue;

      const question = Number(match[1]);
      const answer = match[2];

      if (
        question < 1 ||
        question > questionCount ||
        !allowed.has(answer)
      ) {
        continue;
      }

      if (!answers[question - 1]) {
        answers[question - 1] = answer;
        recognized++;
      }
    }

    // Second attempt: read clean one-letter-per-line answer lists.
    if (recognized === 0) {
      const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim().toUpperCase())
        .filter(Boolean);

      const letterLines = lines.filter((line) =>
        allowed.has(line)
      );

      const cleanList =
        letterLines.length >= 3 &&
        letterLines.length === lines.length;

      if (cleanList) {
        letterLines
          .slice(0, questionCount)
          .forEach((answer, index) => {
            answers[index] = answer;
            recognized++;
          });
      }
    }

    return {
      answers,
      recognized,
      text,
      note:
        recognized > 0
          ? `OCR detected ${recognized} of ${questionCount} answers. Review every answer before marking.`
          : "No answers were confidently detected. Try a clearer image or enter the answers manually."
    };
  } finally {
    await worker.terminate();
  }
}
