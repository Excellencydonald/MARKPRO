
import { createWorker } from "tesseract.js";
import { pipeline } from "@huggingface/transformers";

export type RecognitionResult = {
  answers: string[];
  recognized: number;
  text: string;
  note: string;
};

type OCRPipeline = (
  image: Blob
) => Promise<Array<{ generated_text?: string }>>;

let handwritingModel: OCRPipeline | null = null;
let modelPromise: Promise<OCRPipeline> | null = null;

function normalizeText(value: string): string {
  return value
    .toUpperCase()
    .replace(/\r/g, "\n")
    .replace(/[①❶➀]/g, "1")
    .replace(/[②❷➁]/g, "2")
    .replace(/[③❸➂]/g, "3")
    .replace(/[④❹➃]/g, "4")
    .replace(/[⑤❺➄]/g, "5")
    .replace(/[⑥❻➅]/g, "6")
    .replace(/[⑦❼➆]/g, "7")
    .replace(/[⑧❽➇]/g, "8")
    .replace(/[⑨❾➈]/g, "9")
    .replace(/[⑩❿]/g, "10")
    .replace(/[\u20dd\u20e3]/g, "");
}

function parseAnswers(
  text: string,
  questionCount: number,
  options: string[]
): string[] {
  const answers = Array(questionCount).fill("");
  const allowed = new Set(options.map(x => x.toUpperCase()));

  const lines = normalizeText(text)
    .split("\n")
    .map(x => x.trim())
    .filter(Boolean);

  // Numbered answers such as 1. A or 2) B.
  for (const line of lines) {
    const match = line.match(
      /^\s*[\[(]?\s*(\d{1,3})\s*[\])}.:\-]?\s*([A-J])\s*$/i
    );

    if (!match) continue;

    const number = Number(match[1]);
    const answer = match[2].toUpperCase();

    if (
      number >= 1 &&
      number <= questionCount &&
      allowed.has(answer)
    ) {
      answers[number - 1] = answer;
    }
  }

  // Number and answer on adjacent lines.
  for (let i = 0; i < lines.length - 1; i++) {
    const numberMatch = lines[i].match(
      /^\s*[\[(]?\s*(\d{1,3})\s*[\])}.:]?\s*$/
    );

    const answerMatch = lines[i + 1].match(
      /^\s*[^A-J]*([A-J])[^A-J]*\s*$/i
    );

    if (!numberMatch || !answerMatch) continue;

    const number = Number(numberMatch[1]);
    const answer = answerMatch[1].toUpperCase();

    if (
      number >= 1 &&
      number <= questionCount &&
      allowed.has(answer)
    ) {
      answers[number - 1] = answer;
    }
  }

  // Only use a clean one-letter-per-line list when
  // no numbered answers were found.
  const letterLines = lines.map(line => {
    const cleaned = line
      .replace(/^\s*\d{1,3}\s*[).:\-]?\s*/, "")
      .trim();

    return /^[A-J]$/i.test(cleaned)
      ? cleaned.toUpperCase()
      : "";
  });

  const cleanLetters = letterLines.filter(Boolean);

  if (
    answers.filter(Boolean).length === 0 &&
    cleanLetters.length >= 3
  ) {
    cleanLetters
      .slice(0, questionCount)
      .forEach((answer, index) => {
        answers[index] = allowed.has(answer) ? answer : "";
      });
  }

  return answers;
}

async function getHandwritingModel(): Promise<OCRPipeline> {
  if (handwritingModel) return handwritingModel;

  if (!modelPromise) {
    modelPromise = (async () => {
      const createPipeline = pipeline as any;

      const recognizer = await createPipeline(
        "image-to-text",
        "Xenova/trocr-small-handwritten"
      );

      return recognizer as OCRPipeline;
    })();
  }

  try {
    handwritingModel = await modelPromise;
    return handwritingModel;
  } catch (error) {
    modelPromise = null;
    throw error;
  }
}

/**
 * Crop the page into horizontal answer rows.
 * This works best when answers are arranged in a
 * reasonably even vertical list.
 */
async function createAnswerRows(
  image: Blob,
  questionCount: number
): Promise<Blob[]> {
  const bitmap = await createImageBitmap(image);

  try {
    const rows: Blob[] = [];

    const topMargin = Math.floor(bitmap.height * 0.04);
    const bottomMargin = Math.floor(bitmap.height * 0.04);
    const usableHeight =
      bitmap.height - topMargin - bottomMargin;

    const rowHeight = usableHeight / questionCount;

    if (rowHeight < 8) {
      throw new Error("Image is too small for row recognition.");
    }

    const scale = Math.min(2, 1600 / bitmap.width);

    for (let i = 0; i < questionCount; i++) {
      const center = topMargin + (i + 0.5) * rowHeight;
      const cropHeight = Math.min(
        bitmap.height,
        Math.max(1, Math.ceil(rowHeight * 1.25))
      );

      const sourceY = Math.max(
        0,
        Math.min(
          bitmap.height - cropHeight,
          Math.floor(center - cropHeight / 2)
        )
      );

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(cropHeight * scale));

      const context = canvas.getContext("2d");

      if (!context) continue;

      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";

      context.drawImage(
        bitmap,
        0,
        sourceY,
        bitmap.width,
        cropHeight,
        0,
        0,
        canvas.width,
        canvas.height
      );

      const blob = await new Promise<Blob | null>(resolve => {
        canvas.toBlob(resolve, "image/png");
      });

      if (blob) rows.push(blob);
    }

    return rows;
  } finally {
    bitmap.close();
  }
}

/**
 * Accept only an isolated answer letter.
 * Words and multiple-letter outputs are rejected
 * instead of being guessed.
 */
function extractSingleAnswer(
  text: string,
  options: string[]
): string {
  const allowed = new Set(options.map(x => x.toUpperCase()));

  const tokens = normalizeText(text)
    .split(/[^A-Z]+/)
    .filter(Boolean);

  const candidates = tokens.filter(
    token => token.length === 1 && allowed.has(token)
  );

  const unique = [...new Set(candidates)];

  return unique.length === 1 ? unique[0] : "";
}

async function recognizeRows(
  image: Blob,
  questionCount: number,
  options: string[]
): Promise<{
  answers: string[];
  diagnostics: string[];
}> {
  const recognizer = await getHandwritingModel();

  const rows = await createAnswerRows(image, questionCount);
  const answers = Array(questionCount).fill("");
  const diagnostics: string[] = [];

  // Keep mobile processing manageable.
  const maximumRows = Math.min(rows.length, 100);

  for (let i = 0; i < maximumRows; i++) {
    try {
      const output = await recognizer(rows[i]);

      const text = output
        .map(item => item.generated_text || "")
        .filter(Boolean)
        .join(" ");

      if (text.trim()) {
        diagnostics.push(
          `[Handwriting row ${i + 1}]\n${text}`
        );

        answers[i] = extractSingleAnswer(text, options);
      }
    } catch (error) {
      console.error(
        `MARKPRO handwriting row ${i + 1} failed:`,
        error
      );

      diagnostics.push(
        `[Handwriting row ${i + 1}]\nRecognition failed.`
      );
    }
  }

  if (questionCount > maximumRows) {
    diagnostics.push(
      `Handwriting recognition was limited to ${maximumRows} rows on this device.`
    );
  }

  return { answers, diagnostics };
}

async function createEnhancedImage(
  image: Blob
): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(image);

    try {
      const scale = Math.min(
        2,
        1800 / Math.max(bitmap.width, bitmap.height)
      );

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));

      const context = canvas.getContext("2d");
      if (!context) return null;

      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";

      context.drawImage(
        bitmap,
        0,
        0,
        canvas.width,
        canvas.height
      );

      const frame = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height
      );

      const pixels = frame.data;

      for (let i = 0; i < pixels.length; i += 4) {
        const gray =
          0.299 * pixels[i] +
          0.587 * pixels[i + 1] +
          0.114 * pixels[i + 2];

        const enhanced = Math.max(
          0,
          Math.min(255, (gray - 128) * 1.35 + 145)
        );

        pixels[i] = enhanced;
        pixels[i + 1] = enhanced;
        pixels[i + 2] = enhanced;
      }

      context.putImageData(frame, 0, 0);

      return await new Promise<Blob | null>(resolve => {
        canvas.toBlob(resolve, "image/png");
      });
    } finally {
      bitmap.close();
    }
  } catch (error) {
    console.error("MARKPRO image enhancement error:", error);
    return null;
  }
}

export async function recognizeAnswerSheet(
  image: Blob,
  questionCount: number,
  options: string[]
): Promise<RecognitionResult> {
  if (typeof window === "undefined") {
    throw new Error("Recognition must run in a browser.");
  }

  if (!image || image.size === 0) {
    throw new Error("The selected image is empty.");
  }

  if (!questionCount || questionCount < 1) {
    throw new Error("The question count is invalid.");
  }

  const answers = Array(questionCount).fill("");
  const diagnosticText: string[] = [];
  const errors: string[] = [];

  // First attempt: handwriting recognition, one row at a time.
  try {
    const result = await recognizeRows(
      image,
      questionCount,
      options
    );

    result.answers.forEach((answer, index) => {
      if (answer) answers[index] = answer;
    });

    diagnosticText.push(...result.diagnostics);
  } catch (error) {
    console.error("MARKPRO handwriting model error:", error);

    errors.push(
      "Handwriting model could not run. Check your internet connection."
    );
  }

  // Second attempt: Tesseract on the original image.
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    worker = await createWorker("eng");

    const original = await worker.recognize(image);
    const originalText = original.data.text || "";

    if (originalText.trim()) {
      diagnosticText.push(
        "[Tesseract original]\n" + originalText
      );
    }

    const originalAnswers = parseAnswers(
      originalText,
      questionCount,
      options
    );

    originalAnswers.forEach((answer, index) => {
      if (!answers[index] && answer) {
        answers[index] = answer;
      }
    });

    // Third attempt: enhanced image.
    if (answers.filter(Boolean).length < questionCount) {
      const enhanced = await createEnhancedImage(image);

      if (enhanced) {
        const result = await worker.recognize(enhanced);
        const enhancedText = result.data.text || "";

        if (enhancedText.trim()) {
          diagnosticText.push(
            "[Tesseract enhanced]\n" + enhancedText
          );
        }

        const enhancedAnswers = parseAnswers(
          enhancedText,
          questionCount,
          options
        );

        enhancedAnswers.forEach((answer, index) => {
          if (!answers[index] && answer) {
            answers[index] = answer;
          }
        });
      }
    }
  } catch (error) {
    console.error("MARKPRO Tesseract error:", error);
    errors.push("Tesseract recognition could not complete.");
  } finally {
    if (worker) {
      await worker.terminate();
    }
  }

  const recognized = answers.filter(Boolean).length;

  return {
    answers,
    recognized,
    text: diagnosticText.join("\n\n---\n\n"),
    note: recognized
      ? `Recognition suggested ${recognized} of ${questionCount} answers. Verify every answer manually.`
      : errors.length
        ? `No answers detected. ${errors.join(" ")}`
        : "No reliable answers detected. Please review the original image and enter answers manually."
  };
}
