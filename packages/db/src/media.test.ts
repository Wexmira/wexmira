import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeBase64, inspectImage, mediaFileName, svgProblems } from "./media.js";
import { PNG_1PX } from "./testing.js";

const jpeg = (w: number, h: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
const gif = (w: number, h: number) => Buffer.concat([Buffer.from("GIF89a"), Buffer.from([w & 255, w >> 8, h & 255, h >> 8]), Buffer.alloc(10)]);
const webpLossless = (w: number, h: number) => {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "latin1");
  b.write("WEBPVP8L", 8, "latin1");
  b.writeUInt32LE(((h - 1) << 14) | (w - 1), 21);
  return b;
};

test("pictures are recognised by their bytes, with their size", () => {
  assert.deepEqual(inspectImage(Buffer.from(PNG_1PX, "base64")), { mime: "image/png", ext: "png", width: 1, height: 1 });
  assert.deepEqual(inspectImage(jpeg(640, 480)), { mime: "image/jpeg", ext: "jpg", width: 640, height: 480 });
  assert.deepEqual(inspectImage(gif(32, 16)), { mime: "image/gif", ext: "gif", width: 32, height: 16 });
  assert.deepEqual(inspectImage(webpLossless(300, 200)), { mime: "image/webp", ext: "webp", width: 300, height: 200 });
  assert.deepEqual(inspectImage(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="64px" height="32"></svg>')), { mime: "image/svg+xml", ext: "svg", width: 64, height: 32 });
  // A name or a content type can't make a non-picture pass.
  assert.throws(() => inspectImage(Buffer.from("%PDF-1.7 fake picture.png")), /Not a supported picture/);
  assert.throws(() => inspectImage(Buffer.from("MZ\x90\0 executable......")), /Not a supported picture/);
  assert.throws(() => inspectImage(gif(20000, 10)), /largest side/);
  assert.throws(() => inspectImage(Buffer.alloc(4)), /too small/);
  // QA21-2: a cut-off PNG is a clean ImageError (was a RangeError -> HTTP 500); QA21-3: 0 px pictures are refused.
  const png = Buffer.from(PNG_1PX, "base64");
  for (const n of [12, 16, 20, 23]) assert.throws(() => inspectImage(png.subarray(0, n)), /cut off|too small/, `${n} bytes`);
  const zero = Buffer.from(png);
  zero.writeUInt32BE(0, 16);
  zero.writeUInt32BE(0, 20);
  assert.throws(() => inspectImage(zero), /0x0 px/);
  assert.throws(() => inspectImage(gif(0, 10)), /0x10 px/);
});

test("unsafe SVGs are refused", () => {
  const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
  assert.deepEqual(svgProblems(svg('<rect width="4" height="4"/><use href="#a"/>')), []);
  assert.match(svgProblems(svg("<script>alert(1)</script>")).join(), /script/);
  assert.match(svgProblems(svg('<rect onclick="x()"/>')).join(), /event handlers/);
  assert.match(svgProblems(svg('<a href="https://evil.example">x</a>')).join(), /links to other files/);
  assert.match(svgProblems(svg('<image xlink:href="javascript:alert(1)"/>')).join(), /javascript/);
  assert.match(svgProblems(svg("<foreignObject><iframe/></foreignObject>")).join(), /embeds/);
  assert.match(svgProblems('<!DOCTYPE svg [<!ENTITY a "aaaa">]>' + svg("&a;")).join(), /entities/);
  assert.match(svgProblems(svg("<style>@import url(https://x.example/a.css)</style>")).join(), /load other files/);
  // QA21-4: namespaced script elements and handlers after "/" or a quote
  assert.match(svgProblems(svg('<x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script>')).join(), /script/);
  assert.match(svgProblems(svg('<rect/onclick="alert(1)"/>')).join(), /event handlers/);
  assert.match(svgProblems(svg('<rect width="1"onclick="alert(1)"/>')).join(), /event handlers/);
  assert.match(svgProblems(svg('<h:iframe xmlns:h="http://www.w3.org/1999/xhtml"/>')).join(), /embeds/);
  assert.deepEqual(svgProblems(svg('<text>Online, one</text><rect class="ongoing"/>')), []);
});

test("base64 and data URLs decode; file names are tidied", () => {
  assert.ok(decodeBase64(`data:image/png;base64,${PNG_1PX}`)!.equals(Buffer.from(PNG_1PX, "base64")));
  assert.ok(decodeBase64(PNG_1PX.match(/.{1,20}/g)!.join("\n"))!.equals(Buffer.from(PNG_1PX, "base64")));
  assert.equal(decodeBase64("data:image/svg+xml,%3Csvg%3E%3C/svg%3E")!.toString(), "<svg></svg>");
  assert.equal(decodeBase64("not base64 at all!"), null);
  assert.equal(mediaFileName("../../etc/passwd", "png"), "passwd.png");
  assert.equal(mediaFileName("Café menu (2).JPG", "jpg"), "Café-menu-2.jpg");
  // Letters of any script stay; control and direction characters don't.
  assert.equal(mediaFileName("ලාංකික photo (1).png", "png"), "ලාංකික-photo-1.png");
  assert.equal(mediaFileName("தமிழ் படம்.png", "png"), "தமிழ்-படம்.png");
  assert.equal(mediaFileName("evil‮gnp.exe <x>.png", "png"), "evil-gnp.exe-x.png");
  assert.equal(mediaFileName(undefined, "webp"), "picture.webp");
});
