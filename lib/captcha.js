// Reads a captcha image with a local vision model: the prompt asks for exactly len letters or digits, case kept.
// Needs only an `ask({ user, images, maxTokens })` function that returns the model's text, so it works with any model.
export async function readCaptcha(img, len, ask) {
  const prompt = `Read the ${len} characters in this captcha image, left to right. It is case-sensitive: keep each letter's upper or lower case exactly as drawn. Letters may overlap, be distorted, or be partly cut off at the edges; work out each one from the visible strokes. Ignore the dots and noise. Reply with only those ${len} characters, no spaces.`;
  const code = (await ask({ user: prompt, images: [img], maxTokens: 20 })).replace(/[^A-Za-z0-9]/g, '');
  return code.length === len ? code : null;
}

/**
 * Reads a captcha of any length: the model reads every character it sees, and the reply is accepted when it has
 * between `min` and `max` letters or digits (else null, so the caller asks for a new captcha). Counting the characters
 * is left to the model, so a captcha of another length needs no change here.
 */
export async function readAnyCaptcha(img, ask, { min = 4, max = 8 } = {}) {
  const prompt =
    "Read every character in this captcha image, left to right, whatever their number (usually 4 to 8). It is case-sensitive: keep each letter's upper or lower case exactly as drawn. Letters may overlap, be distorted, or be partly cut off at the edges; work out each one from the visible strokes. Ignore the dots and noise. Reply with only the characters, no spaces.";
  const code = (await ask({ user: prompt, images: [img], maxTokens: 30 })).replace(/[^A-Za-z0-9]/g, '');
  return code.length >= min && code.length <= max ? code : null;
}
