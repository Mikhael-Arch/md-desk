// Easy-to-read passcode generator. Safe to use in the browser (no secrets here).
// Words are short, common, and hard to confuse when read aloud or typed on a phone.
export const WORDS = (
  "acorn amber angel apple apron arrow aspen atlas bacon badge baker bamboo banjo basil beach beans berry " +
  "bison blaze bloom bongo brave bread brick bridge brook brush bunny cabin cactus camel candy canoe cargo " +
  "carrot cedar chalk charm cherry chess chili cider cloud clove cobra cocoa comet coral cotton crane crisp " +
  "crown daisy delta denim diner dolphin donut dove dragon dream eagle easel ember emerald falcon fern fig " +
  "flame flute forest fox frost garden gecko ginger glow goose grape gravy hammer harbor hazel heron honey " +
  "igloo indigo island ivory jacket jade jelly jolly juice kayak kettle kiwi koala ladder lagoon lemon lily " +
  "lime llama lotus lucky mango maple marble meadow melon mint moon mosaic nectar noble nutmeg oasis ocean " +
  "olive onion orbit otter owl paddle palm panda papaya parrot peach pearl pepper piano pilot plum pocket " +
  "polar pony puffin quail quartz quiet rabbit radar rainbow raven river robin rocket ruby saddle safari " +
  "salsa sandy silver sky snow solar spice spring star sugar summit sunny swan tango tiger toast topaz " +
  "tulip tunnel turtle velvet violet walnut water willow window winter wolf yam yellow yoga zebra zest"
).split(" ");

function randomInt(max: number): number {
  // Unbiased random number in [0, max) from the secure random source (browser or Node).
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

export function generateWords(count = 3): string {
  const out: string[] = [];
  while (out.length < count) {
    const w = WORDS[randomInt(WORDS.length)];
    if (!out.includes(w)) out.push(w);
  }
  return out.join("-");
}

export function generateDigits(length = 6): string {
  let s = "";
  while (s.length < length) s += String(randomInt(10));
  // Avoid obvious ones like 111111 or 123456.
  if (/^(\d)\1+$/.test(s) || "0123456789".includes(s) || "9876543210".includes(s)) return generateDigits(length);
  return s;
}
