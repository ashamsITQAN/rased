// What the Windows launcher needs to run on a computer that has only Windows: cmd misreads a .bat with LF line ends or Arabic
// in it, and PowerShell 5.1 reads a script with no byte order mark in the computer's old code page.
const fs = require("fs"), path = require("path"), root = path.join(__dirname, ".."), fails = [];
const crlf = (b) => !/[^\r]\n/.test(b.toString("latin1"));
const bats = fs.readdirSync(root).filter((f) => f.endsWith(".bat"));
if (bats.length !== 1) fails.push("one .bat expected: " + bats.join(", "));
bats.forEach((f) => { const b = fs.readFileSync(path.join(root, f)); if (!crlf(b)) fails.push(".bat: LF line ends"); if (b.some((x) => x > 127)) fails.push(".bat: not ASCII"); });
const ps = fs.readFileSync(path.join(root, "start.ps1"));
if (ps.subarray(0, 3).toString("hex") !== "efbbbf") fails.push("start.ps1: no byte order mark");
if (!crlf(ps)) fails.push("start.ps1: LF line ends");
// the check for files left out of a copy finds every script of the page
const re = new RegExp(/Matches\(\$html, '(.+?)'\)/.exec(ps.toString("utf8"))[1], "g"), html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const found = [...html.matchAll(re)].map((m) => m[1]), all = (html.match(/<script (?:defer )?src=/g) || []).length;
if (found.length !== all || !found.includes("munajjam.js")) fails.push("start.ps1 finds " + found.length + " of the page's " + all + " scripts");
console.log("launcher: " + found.length + " scripts checked for" + (fails.length ? " — " + fails.length + " failures" : ""));
fails.forEach((x) => console.log("  " + x)); if (fails.length) process.exit(1);
