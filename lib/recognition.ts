
import { createWorker } from "tesseract.js";

export type RecognitionResult = {
  answers: string[];
  recognized: number;
  text: string;
  note: string;
};

type OCRLine = {
  text?: string;
  score?: number;
  poly?: number[][];
};

const PASS_TIMEOUT = 30000;

let paddlePromise: Promise<any> | null = null;
let handwritingPromise: Promise<any> | null = null;

function withTimeout<T>(
  task: Promise<T>,
  milliseconds: number,
  label: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${milliseconds / 1000} seconds.`));
    }, milliseconds);

    task.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function getPaddleOCR() {
  if (!paddlePromise) {
    paddlePromise = (async () => {
      const { PaddleOCR } = await import("@paddleocr/paddleocr-js");

      return PaddleOCR.create({
        lang: "en",
        ocrVersion: "PP-OCRv5",
        ortOptions: {
          backend: "wasm",
          numThreads: 2
        }
      });
    })().catch(error => {
      paddlePromise = null;
      throw error;
    });
  }

  return paddlePromise;
}

async function getHandwritingModel() {
  if (!handwritingPromise) {
    handwritingPromise = (async () => {
      const { pipeline } = await import("@huggingface/transformers");

      return pipeline(
        "image-to-text",
        "Xenova/trocr-small-handwritten",
        {
          device: "wasm",
          dtype: "q8"
        }
      );
    })().catch(error => {
      handwritingPromise = null;
      throw error;
    });
  }

  return handwritingPromise;
}

function normalizeText(value: string): string {
  return value
    .toUpperCase()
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
    .replace(/\r/g, "\n")
    .replace(/[\u20dd\u20e3]/g, "");
}

function parseAnswers(
  text: string,
  questionCount: number,
  options: string[]
): string[] {
  const answers = Array(questionCount).fill("");
  const allowed = new Set(options.map(option => option.toUpperCase()));

  const lines = normalizeText(text)
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);

  // Numbered formats such as 1. A, (3) C and 4 - B.
  for (const line of lines) {
    const match = line.match(
      /(?:^|[^0-9])(\d{1,3})\s*[).}\]:：.\-]?\s*[^A-J\n]{0,5}([A-J])(?:\b|$)/i
    );

    if (!match) continue;

    const question = Number(match[1]);
    const answer = match[2].toUpperCase();

    if (
      question >= 1 &&
      question <= questionCount &&
      allowed.has(answer)
    ) {
      answers[question - 1] = answer;
    }
  }

  // Number on one line, answer on the next.
  if (answers.filter(Boolean).length < 2) {
    for (let i = 0; i < lines.length - 1; i++) {
      const numberMatch = lines[i].match(
        /^(?:\(|\[)?(\d{1,3})(?:\)|\])?\.?$/
      );

      const answerMatch = lines[i + 1].match(
        /^[^A-J]*([A-J])[^A-J]*$/
      );

      if (!numberMatch || !answerMatch) continue;

      const question = Number(numberMatch[1]);
      const answer = answerMatch[1].toUpperCase();

      if (
        question >= 1 &&
        question <= questionCount &&
        allowed.has(answer)
      ) {
        answers[question - 1] = answer;
      }
    }
  }

  // One answer letter per line.
  const letterLines = lines
    .map(line => {
      const cleaned = line
        .replace(/[0-9()[\]{},.:;\-]/g, " ")
        .replace(/[^A-J]/g, " ")
        .trim();

      const tokens = cleaned.split(/\s+/).filter(Boolean);

      return tokens.length === 1 && allowed.has(tokens[0])
        ? tokens[0]
        : "";
    })
    .filter(Boolean);

  if (answers.filter(Boolean).length === 0 && letterLines.length >= 3) {
    letterLines
      .slice(0, questionCount)
      .forEach((answer, index) => {
        answers[index] = answer;
      });
  }

  return answers;
}

function mergeAnswers(target: string[], incoming: string[]) {
  incoming.forEach((answer, index) => {
    if (!target[index] && answer) {
      target[index] = answer;
    }
  });
}

async function recognizeWithPaddle(image: Blob): Promise<{
  text: string;
  lines: OCRLine[];
}> {
  const engine = await getPaddleOCR();
  const [result] = await engine.predict(image);
  const lines: OCRLine[] = result?.items || [];

  return {
    text: lines.map(line => line.text || "").join("\n"),
    lines
  };
}

function cropPolygon(
  source: ImageBitmap,
  polygon: number[][]
): HTMLCanvasElement | null {
  if (!polygon || polygon.length < 4) return null;

  const xs = polygon.map(point => point[0]);
  const ys = polygon.map(point => point[1]);

  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.min(source.width, Math.ceil(Math.max(...xs)));
  const bottom = Math.min(source.height, Math.ceil(Math.max(...ys)));

  const width = right - left;
  const height = bottom - top;

  if (width < 4 || height < 4) return null;

  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;

  const context = canvas.getContext("2d");
  if (!context) return null;

  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";

  context.drawImage(
    source,
    left,
    top,
    width,
    height,
    0,
    0,
    canvas.width,
    canvas.height
  );

  return canvas;
}

async function recognizeHandwriting(
  image: Blob,
  lines: OCRLine[]
): Promise<string> {
  const validLines = lines.filter(
    line => line.poly && line.poly.length >= 4
  );

  if (!validLines.length) return "";

  const model = await getHandwritingModel();
  const bitmap = await createImageBitmap(image);

  try {
    const sortedLines = [...validLines].sort((a, b) => {
      const ay = Math.min(...a.poly!.map(point => point[1]));
      const by = Math.min(...b.poly!.map(point => point[1]));
      return ay - by;
    });

    const output: string[] = [];

    for (const line of sortedLines) {
      const crop = cropPolygon(bitmap, line.poly!);
      if (!crop) continue;

      const result = await model(crop);
      const generated = result?.[0]?.generated_text;

      if (generated) {
        output.push(generated.trim());
      }
    }

    return output.join("\n");
  } finally {
    bitmap.close();
  }
}

async function makeEnhancedImage(
  image: Blob
): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(image);

    try {
      const scale = Math.min(
        2,
        1800 / Math.max(bitmap.width, bitmap.height)
      );

      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;

      const context = canvas.getContext("2d");
      if (!context) return null;

      context.drawImage(bitmap, 0, 0, width, height);

      const frame = context.getImageData(0, 0, width, height);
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
    console.warn("Image enhancement failed:", error);
    return null;
  }
}

async function recognizeWithTesseract(
  image: Blob
): Promise<string> {
  const worker = await createWorker("eng");

  try {
    const result = await worker.recognize(image);
    return result.data.text || "";
  } finally {
    await worker.terminate();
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

  const answers = Array(questionCount).fill("");
  const allText: string[] = [];
  const errors: string[] = [];

  // Pass 1: PaddleOCR.
  let paddleLines: OCRLine[] = [];

  try {
    const paddle = await withTimeout(
      recognizeWithPaddle(image),
      PASS_TIMEOUT,
      "PaddleOCR"
    );

    paddleLines = paddle.lines;

    if (paddle.text) {
      allText.push("[PaddleOCR]\n" + paddle.text);
      mergeAnswers(
        answers,
        parseAnswers(paddle.text, questionCount, options)
      );
    }
  } catch (error) {
    console.error("PaddleOCR failed:", error);
    errors.push(
      error instanceof Error ? error.message : "PaddleOCR failed."
    );
  }

  // Pass 2: TrOCR, only when PaddleOCR found text regions.
  if (
    answers.filter(Boolean).length < questionCount &&
    paddleLines.length
  ) {
    try {
      const handwritingText = await withTimeout(
        recognizeHandwriting(image, paddleLines),
        PASS_TIMEOUT,
        "TrOCR"
      );

      if (handwritingText) {
        allText.push("[TrOCR handwriting]\n" + handwritingText);
        mergeAnswers(
          answers,
          parseAnswers(handwritingText, questionCount, options)
        );
      }
    } catch (error) {
      console.error("TrOCR failed:", error);
      errors.push(
        error instanceof Error ? error.message : "TrOCR failed."
      );
    }
  }

  // Pass 3: Tesseract on the original image.
  if (answers.filter(Boolean).length < questionCount) {
    try {
      const originalText = await withTimeout(
        recognizeWithTesseract(image),
        PASS_TIMEOUT,
        "Tesseract original image"
      );

      if (originalText) {
        allText.push("[Tesseract original]\n" + originalText);
        mergeAnswers(
          answers,
          parseAnswers(originalText, questionCount, options)
        );
      }
    } catch (error) {
      console.error("Tesseract original pass failed:", error);
      errors.push(
        error instanceof Error ? error.message : "Tesseract failed."
      );
    }
  }

  // Pass 4: Tesseract on an enhanced image.
  if (answers.filter(Boolean).length < questionCount) {
    try {
      const enhanced = await withTimeout(
        makeEnhancedImage(image),
        10000,
        "Image enhancement"
      );

      if (enhanced) {
        const enhancedText = await withTimeout(
          recognizeWithTesseract(enhanced),
          PASS_TIMEOUT,
          "Tesseract enhanced image"
        );

        if (enhancedText) {
          allText.push("[Tesseract enhanced]\n" + enhancedText);
          mergeAnswers(
            answers,
            parseAnswers(enhancedText, questionCount, options)
          );
        }
      }
    } catch (error) {
      console.error("Enhanced OCR failed:", error);
      errors.push(
        error instanceof Error ? error.message : "Enhanced OCR failed."
      );
    }
  }

  const recognized = answers.filter(Boolean).length;

  return {
    answers,
    recognized,
    text: allText.join("\n\n---\n\n"),
    note: recognized
      ? `Recognition suggested ${recognized} of ${questionCount} answers. Check every suggestion against the original sheet.`
      : errors.length
        ? `No answers were detected. ${errors.join(" ")} You can enter answers manually.`
        : "No answers were confidently detected. Try a clearer image or enter answers manually."
  };
}
