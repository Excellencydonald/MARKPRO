
import { createWorker } from "tesseract.js";

export type RecognitionResult = {
  answers: string[];
  recognized: number;
  text: string;
  note: string;
};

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
  const allowed = new Set(
    options.map(option => option.toUpperCase())
  );

  const lines = normalizeText(text)
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);

  // Read numbered answers such as 1. A, (2) B or 3 - C.
  for (const line of lines) {
    const match = line.match(
      /^\s*[\[(]?\s*(\d{1,3})\s*[\])}.:\-]?\s*([A-J])\s*$/i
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

  // Read formats where the question number and answer
  // appear on separate lines.
  for (let i = 0; i < lines.length - 1; i++) {
    const numberMatch = lines[i].match(
      /^\s*[\[(]?\s*(\d{1,3})\s*[\])}.:]?\s*$/
    );

    const answerMatch = lines[i + 1].match(
      /^\s*[^A-J]*([A-J])[^A-J]*\s*$/i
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

  // Read one answer letter per line.
  const letterLines = lines
    .map(line => {
      const cleaned = line
        .replace(/^\s*\d{1,3}\s*[).:\-]?\s*/, "")
        .replace(/[^A-J]/g, " ")
        .trim();

      const tokens = cleaned.split(/\s+/).filter(Boolean);

      return tokens.length === 1 && allowed.has(tokens[0])
        ? tokens[0]
        : "";
    })
    .filter(Boolean);

  if (
    answers.filter(Boolean).length === 0 &&
    letterLines.length >= 3
  ) {
    letterLines
      .slice(0, questionCount)
      .forEach((answer, index) => {
        answers[index] = answer;
      });
  }

  return answers;
}

async function enhanceImage(image: Blob): Promise<Blob | null> {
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

      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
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

  const answers = Array(questionCount).fill("");
  const allText: string[] = [];
  const errors: string[] = [];

  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    console.log("MARKPRO: Starting Tesseract-only recognition.");

    worker = await createWorker("eng");

    console.log("MARKPRO: Tesseract worker ready.");

    // First pass: original image.
    try {
      const originalResult = await worker.recognize(image);
      const originalText = originalResult.data.text || "";

      console.log("MARKPRO Tesseract original text:", originalText);

      if (originalText.trim()) {
        allText.push("[Tesseract original]\n" + originalText);

        const detected = parseAnswers(
          originalText,
          questionCount,
          options
        );

        detected.forEach((answer, index) => {
          if (answer) answers[index] = answer;
        });
      }
    } catch (error) {
      console.error("MARKPRO original OCR failed:", error);
      errors.push("Original image recognition failed.");
    }

    // Second pass: enhanced image, if answers are still missing.
    if (answers.filter(Boolean).length < questionCount) {
      const enhanced = await enhanceImage(image);

      if (enhanced) {
        try {
          const enhancedResult = await worker.recognize(enhanced);
          const enhancedText = enhancedResult.data.text || "";

          console.log("MARKPRO Tesseract enhanced text:", enhancedText);

          if (enhancedText.trim()) {
            allText.push("[Tesseract enhanced]\n" + enhancedText);

            const detected = parseAnswers(
              enhancedText,
              questionCount,
              options
            );

            detected.forEach((answer, index) => {
              if (!answers[index] && answer) {
                answers[index] = answer;
              }
            });
          }
        } catch (error) {
          console.error("MARKPRO enhanced OCR failed:", error);
          errors.push("Enhanced image recognition failed.");
        }
      }
    }
  } finally {
    if (worker) {
      await worker.terminate();
      console.log("MARKPRO: Tesseract worker terminated.");
    }
  }

  const recognized = answers.filter(Boolean).length;

  return {
    answers,
    recognized,
    text: allText.join("\n\n---\n\n"),
    note: recognized > 0
      ? `Tesseract suggested ${recognized} of ${questionCount} answers. Verify every answer manually.`
      : errors.length
        ? `No answers detected. ${errors.join(" ")}`
        : "Tesseract could not detect answers in this image. Please check the image or enter answers manually."
  };
}
