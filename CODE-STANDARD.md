# House code standard

Everything we build for this client follows this file: sites, apps, scripts, workers. The test is
simple. If the repository is handed to a paying client, that client should read it as the work of one
careful engineer, not as output from a tool.

A rule here never wins over working code. When a rule would break something that works, the working
code stays and the exception is written in the commit message.

## 1. Layout

New projects start from this tree. Existing projects keep the shape they already have: renaming
folders in a running product is not worth the risk.

```
<project>/
  README.md          what it is, the stack, how to run it, the file map
  CODE-STANDARD.md   this file
  .gitignore
  site/              what the browser gets: html, css, js, images, fonts
  src/               server or application code, when the project has any
  scripts/           build, import and audit scripts
  data/              source data and local state; never commit records that belong to customers
  docs/              anything longer than a README section
```

One entry point per project. A script that runs once during setup belongs in `scripts/`, not at the
root.

## 2. Stack

Plain HTML, CSS and JavaScript. No framework, no bundler, no build step unless the project genuinely
needs one, and then the reason is written in the README.

Prefer the standard library. A dependency has to earn its place: it should do something we would
otherwise have to write and maintain ourselves.

Server code runs on Node with no npm packages when it can. Front-end code ships as files the browser
loads directly.

## 3. Naming

- Files and folders: kebab-case (`order-status.html`, `menu-data.js`).
- Functions and variables: camelCase. Constants that never change: UPPER_SNAKE.
- A name says what the thing is: `receiptLines`, not `processData`. `deliveryZones`, not `zones2`.
- One name per idea across the whole project. If it is an order in the API, it is an order in the
  dashboard and on the receipt. No synonyms for the same thing.
- No single letters outside a loop index, and no abbreviation that only the author understands.

## 4. Comments

A comment explains why. The code already says what.

```js
// 58 mm paper prints 48 mm, so the receipt is laid out at 384 dots and the rest is
// margin; otherwise the printer clips the last character.
const printableWidth = 384;
```

A comment on every line is noise, and it is the clearest sign that the code was not written by hand.
Section headers are fine in a long file: one line, at the seam between two ideas.

## 5. Nothing that reads as generated

- No emoji in code, comments, commit messages or the README.
- No `TODO`, `FIXME` or `placeholder` left behind. If it is not finished, it is not committed.
- No scaffolding: no empty functions, no unused files, no `index2.html`, no copy of a file.
- No dead code. A function nothing calls is deleted, not commented out. Git remembers it.
- No commented-out blocks, for the same reason.
- No `console.log` left in from debugging. A server or a command-line tool prints what the operator
  needs through one small log helper with one prefix; that output is intentional and stays.
- No generic names: `data`, `temp`, `item1`, `handleClick2`, or a `utils.js` with no theme.
- Demo data is labelled as demo data, in the file and in the README.

## 6. README

Every project has an English `README.md` at the root with these sections, in this order:

1. **What it is.** Two or three sentences: what the product does and who uses it.
2. **Stack.** A short table or list: language, runtime, dependencies, storage, hosting.
3. **How to run it.** The exact commands, from a clean checkout to a working page, including the
   environment variables and where the data lives.
4. **File map.** Every file and folder at the root, one line each.

Anything longer than a section goes in `docs/`. A second language is welcome as `README.<lang>.md`;
English stays at `README.md`.

## 7. Commits

One line, imperative, English, no full stop, under 72 characters:

```
Add delivery zones to checkout
Fix receipt clipping on 58 mm paper
Remove the unused publicOrder helper
```

Body text, when it is needed, says why the change was made, wrapped at 72 characters. One change per
commit. Never `update`, `fixes`, `wip`, `final`, or a message that repeats the diff.

## 8. Formatting

Two spaces per indentation level in JavaScript, HTML, CSS, JSON and Markdown. Semicolons in
JavaScript. Single quotes for strings in JavaScript, double quotes in HTML attributes and in JSON.
Straight quotes only, never typographic ones. Every file ends with one newline.

One style per language, applied to the whole file. No project with one file on 4 spaces next to
another on 2.

## 9. When in doubt

Read the file you are about to change and match it. Consistency inside a project beats a rule in this
document. If a file contradicts itself, fix the part you touched and leave the rest for a dedicated
pass.
