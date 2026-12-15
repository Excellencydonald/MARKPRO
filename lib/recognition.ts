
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

  // Numbered answers: 1. A, 2) B, 3 - C.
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

  // One answer letter per line.
  const letterLines = lines.map(line => {
    const cleaned = line
      .replace(/^\s*\d{1,3}\s*[).:\-]?\s*/, "")
      .replace(/[^A-J]/g, " ")
      .trim();

    const tokens = cleaned.split(/\s+/).filter(Boolean);

    return tokens.length === 1 && allowed.has(tokens[0])
      ? tokens[0]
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
        answers[index] = answer;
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

async function createEnhancedImage(image: Blob): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(image);

    try {
      const maxDimension = 1800;
      const scale = Math.min(
        2,
        maxDimension / Math.max(bitmap.width, bitmap.height)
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

// Divide the page into overlapping horizontal sections.
// This gives the handwriting model smaller image regions.
async function createSections(image: Blob): Promise<Blob[]> {
  const bitmap = await createImageBitmap(image);

  try {
    const sections: Blob[] = [];
    const sectionCount = 3;
    const overlap = 0.08;

    for (let i = 0; i < sectionCount; i++) {
      const start = Math.max(
        0,
        Math.floor(
          bitmap.height *
          (i / sectionCount - overlap / 2)
        )
      );

      const end = Math.min(
        bitmap.height,
        Math.ceil(
          bitmap.height *
          ((i + 1) / sectionCount + overlap / 2)
        )
      );

      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = end - start;

      const context = canvas.getContext("2d");
      if (!context) continue;

      context.drawImage(
        bitmap,
        0,
        start,
        bitmap.width,
        end - start,
        0,
        0,
        bitmap.width,
        end - start
      );

      const section = await new Promise<Blob | null>(resolve => {
        canvas.toBlob(resolve, "image/png");
      });

      if (section) sections.push(section);
    }

    return sections;
  } finally {
    bitmap.close();
  }
}

async function runHandwritingRecognition(
  image: Blob
): Promise<string[]> {
  const recognizer = await getHandwritingModel();
  const sections = await createSections(image);
  const results: string[] = [];

  for (let i = 0; i < sections.length; i++) {
    try {
      const output = await recognizer(sections[i]);

      const text = output
        .map(item => item.generated_text || "")
        .filter(Boolean)
        .join("\n");

      if (text.trim()) {
        results.push(
          `[Handwriting model section ${i + 1}]\n${text}`
        );
      }
    } catch (error) {
      console.error(
        `MARKPRO handwriting section ${i + 1} failed:`,
        error
      );
    }
  }

  return results;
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

  const answers = Array(questionCount).fill("");
  const diagnosticText: string[] = [];
  const errors: string[] = [];

  // Handwriting recognition.
  try {
    diagnosticText.push(
      ...await runHandwritingRecognition(image)
    );
  } catch (error) {
    console.error("MARKPRO handwriting model error:", error);
    errors.push(
      "Handwriting model could not run. Check your internet connection and try again."
    );
  }

  // Read the original image with Tesseract as a second method.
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
      if (answer) answers[index] = answer;
    });

    // Try the enhanced image when answers are still missing.
    if (answers.filter(Boolean).length < questionCount) {
      const enhanced = await createEnhancedImage(image);

      if (enhanced) {
        const enhancedResult = await worker.recognize(enhanced);
        const enhancedText = enhancedResult.data.text || "";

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
        : "Neither recognition method detected reliable answers. Please review the original image and enter answers manually."
  };
}
