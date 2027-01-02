// Reads a captcha image with a local vision model: the prompt asks for exactly len letters or digits, case kept.
// Needs only an `ask({ user, images, maxTokens })` function that returns the model's text, so it works with any model.
export async function readCaptcha(img, len, ask) {
  const prompt = `Read the ${len} characters in this captcha image, left to right. It is case-sensitive: keep each letter's upper or lower case exactly as drawn. Letters may overlap, be distorted, or be partly cut off at the edges; work out each one from the visible strokes. Ignore the dots and noise. Reply with only those ${len} characters, no spaces.`;
  const code = (await ask({ user: prompt, images: [img], maxTokens: 20 })).replace(/[^A-Za-z0-9]/g, '');
  return code.length === len ? code : null;
}
