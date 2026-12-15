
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

let paddlePromise: Promise<any> | null = null;
let handwritingPromise: Promise<any> | null = null;

async function getPaddleOCR() {
  if (!paddlePromise) {
    paddlePromise = (async () => {
      const { PaddleOCR } = await import("@paddleocr/paddleocr-js");

      const engine = await PaddleOCR.create({
        lang: "en",
        ocrVersion: "PP-OCRv5",
        ortOptions: {
          backend: "wasm",
          numThreads: 2
        }
      });

      return engine;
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

function parseAnswers(
  text: string,
  questionCount: number,
  options: string[]
): string[] {
  const answers = Array(questionCount).fill("");
  const allowed = new Set(
    options.map(option => option.toUpperCase())
  );

  const lines = text
    .toUpperCase()
    .replace(/\r/g, "\n")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);

  // First: numbered answers such as 1. A or 1) A.
  for (const line of lines) {
    const match = line.match(
      /(?:^|\s)(\d{1,3})\s*[.)\-:：]?\s*([A-J])(?:\b|$)/
    );

    if (!match) continue;

    const question = Number(match[1]);
    const answer = match[2];

    if (
      question >= 1 &&
      question <= questionCount &&
      allowed.has(answer)
    ) {
      answers[question - 1] = answer;
    }
  }

  // Second: clean one-answer-per-line lists.
  if (!answers.some(Boolean)) {
    const letterLines = lines
      .map(line => {
        const match = line.match(/^([A-J])[\s.)]*$/);
        return match?.[1] || "";
      })
      .filter(answer => allowed.has(answer));

    if (letterLines.length >= 3) {
      letterLines
        .slice(0, questionCount)
        .forEach((answer, index) => {
          answers[index] = answer;
        });
    }
  }

  return answers;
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

async function recognizeHandwriting(
  image: Blob,
  lines: OCRLine[]
): Promise<string> {
  const model = await getHandwritingModel();

  const bitmap = await createImageBitmap(image);

  try {
    const sortedLines = [...lines]
      .filter(line => line.poly?.length)
      .sort((a, b) => {
        const ay = Math.min(...a.poly!.map(p => p[1]));
        const by = Math.min(...b.poly!.map(p => p[1]));
        return ay - by;
      });

    const output: string[] = [];

    // TrOCR reads detected text lines individually.
    for (const line of sortedLines) {
      const crop = cropPolygon(bitmap, line.poly!);

      if (!crop) continue;

      try {
        const result = await model(crop);
        const generated = result?.[0]?.generated_text;

        if (generated) {
          output.push(generated.trim());
        }
      } catch (error) {
        console.warn("TrOCR line error:", error);
      }
    }

    return output.join("\n");
  } finally {
    bitmap.close();
  }
}

async function recognizeWithTesseract(image: Blob): Promise<string> {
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
  const allText: string[] = [];
  let answers = Array(questionCount).fill("");
  const errors: string[] = [];

  // 1. PaddleOCR: detect and read text regions.
  let paddleLines: OCRLine[] = [];

  try {
    const paddle = await recognizeWithPaddle(image);

    paddleLines = paddle.lines;
    allText.push(paddle.text);

    answers = parseAnswers(
      paddle.text,
      questionCount,
      options
    );
  } catch (error) {
    console.error("PaddleOCR failed:", error);
    errors.push("PaddleOCR could not initialize or process this image.");
  }

  // 2. TrOCR: read detected handwritten text lines.
  if (answers.filter(Boolean).length < questionCount) {
    try {
      const handwritingText = await recognizeHandwriting(
        image,
        paddleLines
      );

      if (handwritingText) {
        allText.push(handwritingText);

        const handwritingAnswers = parseAnswers(
          handwritingText,
          questionCount,
          options
        );

        handwritingAnswers.forEach((answer, index) => {
          if (!answers[index] && answer) {
            answers[index] = answer;
          }
        });
      }
    } catch (error) {
      console.error("TrOCR failed:", error);
      errors.push("Handwriting recognition could not complete.");
    }
  }

  // 3. Tesseract: additional fallback.
  if (answers.filter(Boolean).length < questionCount) {
    try {
      const fallbackText = await recognizeWithTesseract(image);

      if (fallbackText) {
        allText.push(fallbackText);

        const fallbackAnswers = parseAnswers(
          fallbackText,
          questionCount,
          options
        );

        fallbackAnswers.forEach((answer, index) => {
          if (!answers[index] && answer) {
            answers[index] = answer;
          }
        });
      }
    } catch (error) {
      console.error("Tesseract fallback failed:", error);
      errors.push("Tesseract fallback could not complete.");
    }
  }

  const recognized = answers.filter(Boolean).length;
  const text = allText.join("\n\n--- Recognition engine ---\n\n");

  return {
    answers,
    recognized,
    text,
    note:
      recognized > 0
        ? `Recognition engines suggested ${recognized} of ${questionCount} answers. Check every suggestion against the original image before marking.`
        : errors.length
          ? `No answers were detected. ${errors.join(" ")}`
          : "No answers were confidently detected. Try a clearer image or enter answers manually."
  };
}
