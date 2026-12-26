# Simplify

Simplify is a Vale style for software documentation in plain language. It finds three types of problems:

- Words that hide how strict a statement is, or that add nothing
- Long sentences
- Pages in which a reader cannot find the correct place

The style uses principles of ASD-STE100 Simplified Technical English and of ISO 24495-1, an international standard for plain language. It does not check that a text conforms to them.

Use Vale 3.33.1 or a newer version.

## Levels

| Level | What it tells you | What to do |
|---|---|---|
| `error` | The rule is almost always right. | Change the text and keep all facts, or [keep the term](#keep-a-term). |
| `suggestion` | The rule sees a sign of a problem, not a proof. | Read the text. Change it only if it becomes clearer. |

No rule uses the level `warning`.

## Obey a message

- Keep each condition, limit, number and name.
- Keep the difference between an obligation and a recommendation. For `should`, the message gives you `must` and `we recommend`. Select the one that the source means.
- Read the full page again after you change it.

Some messages have only one replacement, and `vale fix --apply` writes it without a question. We tested each of these words in three or more real sentences. No replacement fits everywhere, so read each changed sentence.

## Rules

| Rule | Level | What it finds |
|---|---|---|
| `AmbiguousThis` | suggestion | `This` or `These` without a noun after it, for example `This is`. |
| `AmericanSpelling` | error | A British spelling, for example `colour`. |
| `EmptyWords` | error | A word that praises or announces and gives no fact, for example `seamless` or `please note that`. |
| `GenderNeutral` | error | Words for one gender, for example `he or she`. |
| `HiddenActor` | suggestion | An obligation that does not tell who does it, for example `must be removed`. |
| `LabelsAsHeadings` | suggestion | Three or more paragraphs in one section that start with a bold label. |
| `LatinAbbreviations` | error | A Latin abbreviation, for example `e.g.`, `i.e.`, or `etc.` |
| `LongSections` | suggestion | A section with more than 150 words in its paragraphs and lists. |
| `Modals` | error | A word that does not show if a statement is mandatory, for example `should`, `may`, or `have to`. |
| `Nominalization` | suggestion | A noun in the position of a verb, for example `do a check of` for `check`. |
| `NotesGiveInformation` | error | An instruction, a limit, or a danger in a note (`NOTE:` or `> [!NOTE]`). |
| `NounClusters` | suggestion | Four or more nouns together, for example `user account settings page`. |
| `NumberComparisons` | error | `above` or `below` before a number, for example `is above 10`. |
| `OneInstructionPerSentence` | suggestion | Two instructions in one sentence. |
| `ParagraphLength` | suggestion | A paragraph with more than six sentences. |
| `PlainWords` | error | A long word or phrase that a short one can replace, for example `utilize` or `in order to`. |
| `SafetyInstructions` | suggestion | A danger in a paragraph that does not start with a signal word, for example `WARNING`. |
| `SentenceLengthDescriptive` | suggestion | A sentence with more than 25 words. |
| `SentenceLengthProcedural` | error | An instruction with more than 20 words. |
| `SlangAndJargon` | error | Slang, for example `a bunch of` or `hack`. |
| `StepOrder` | suggestion | Text that refers back to an earlier step, for example `before you do this`. |
| `UndefinedAbbreviations` | suggestion | The first use of an abbreviation that the page does not explain, for example `NFS`. |
| `WarningPosition` | suggestion | A warning that comes after the steps. |
| `WordChoice` | suggestion | A long word that can also be a technical term or more exact, for example `terminate`. |

## Rules for the structure of a page

`LongSections`, `LabelsAsHeadings`, `StepOrder`, `WarningPosition` and `UndefinedAbbreviations` look for a page that is not easy to follow. An alert is a sign and not a proof. A section with 160 words about one topic can be correct as it is.

### Evidence

- **Headings.** In experiments, readers remembered the organization of a text better when it had headings. They also found a sentence faster when the question named the heading of its section. See the [review by Lemarié and others](https://journals.openedition.org/discours/8600).
- **Order of steps, position of warnings, and abbreviations.** The [style guide of Google](https://developers.google.com/style) for developer documentation gives this advice.
- **Our own count.** We compared 18 pages without a style and 18 pages of 3.0.0. The first group had 2 sections with more than 150 words, and the second had 10. A judge preferred most of the pages without a style.

### What is not proved

The limits of 150 words and three labels are our choice, not a result of research. We know of no study that tested a tool such as Vale on pages that a language model writes. Our own [test with an agent](https://github.com/riicodespretty/vale-simplify#does-the-style-help) measured all rules together, so it does not show the effect of one rule.

## Keep a term

Keep a word when it is a technical term or a name in your project. Add it to the vocabulary of your project, the file `styles/config/vocabularies/<name>/accept.txt`. Write one regular expression on each line:

```text
(?i)terminate signals?
Pivotal
PDU
```

- Write the full name when the word is part of a name.
- Start with `(?i)` to accept capital letters and small letters.
- For the name of a person or a product, do not write `(?i)`.

Add an abbreviation only if all your readers know it. If not, explain it at its first use. `UndefinedAbbreviations` reads each line as Vale does. The line `PDU` accepts only capital letters, and `(?i)pdu` accepts all forms.

The package has a second vocabulary, `Simplify`, with abbreviations that need no explanation, for example `API`. To use the two, write `Vocab = Base, Simplify` in `.vale.ini`. `Base` is an example of a name. Do not add your terms to `Simplify`, because an update replaces the file.

A vocabulary has an effect on `UndefinedAbbreviations`, `StepOrder` and the rules for words, but not on `Modals`. For all other rules, use the next section.

## Stop a rule

For a part of a file, put comments around the text:

```markdown
<!-- vale Simplify.NounClusters = NO -->

The user account settings page has three tabs.

<!-- vale Simplify.NounClusters = YES -->
```

For a file or a file type, add a section to `.vale.ini`:

```ini
[CHANGELOG.md]
Simplify.SentenceLengthProcedural = NO
```

`<!-- vale off -->` and `<!-- vale on -->` stop and start all rules.

## What the rules read

- The rules for words read paragraphs, headings, lists, tables and block quotes. In a source file, they read the comments.
- `LongSections`, `LabelsAsHeadings`, `WarningPosition` and `UndefinedAbbreviations` read only `.md`, `.mdx` and `.markdown` files.
- No rule reads code. The rules for words also skip text in double quotation marks, because it can be a label or a quote.
- In the length of a sentence, each of these counts as one word:
  - Code
  - Text in quotation marks or parentheses
  - A number with its unit
  - A name of more than one word with capital letters, for example `Visual Studio Code`

## Measurements

### Labeled sentences

We compared the style with 214 labeled sentences from software documentation. A label names a problem of clarity, for example an instruction with more than 20 words.

- 88% of the errors (23 of 26) agree with the labels. Our target was 90%. The three false errors are `should`, `might` and `might want to`. We added no exception for them, because it would only fit the rule to these sentences.
- 75% of the suggestions (9 of 12) agree with the labels. The number of alerts is small, so this share is not exact.
- The style finds 65% of the labeled problems (32 of 49). Thus a person must also read the text.

Two separate calls of a language model made the labels, and we kept only the sentences on which they agreed. This agreement shows that the labels are repeatable, not that they are correct. For some rules, for example `Nominalization`, no sentence has a label.

### Clear pages

On 18 clear pages, the style gives 32 errors and 40 suggestions. 3.0.0 gave 752 errors and 551 suggestions. An agent wrote these pages without a style, and a judge preferred most of them to the pages of 3.0.0. An alert on them is thus probably false.

## Known limits

### Words

- **Meaning.** The rules see the spelling of a word, not its meaning.
- **Missed sentences.** `Modals` reports `might have` only before a word such as `a`, `the` or `no`. It reports `have to` only after a simple subject, for example `you` or `the administrator`. In other sentences, the words can have a different meaning.
- **Position before a number.** In `Put the label above 2 buttons`, `above` gives a position, but it gets an error. Write the number as a word.
- **Names.** A name can be a word that the style reports, for example `Pivotal`. Add it to your vocabulary.
- **Quotation marks.** Text between single quotation marks or between `« »` gets alerts. After a double quotation mark without a second one, the rules for words skip the remaining text of the paragraph.
- **Front matter.** Vale also reads the text fields at the start of a file, and `vale fix --apply` can change them.

### Rare wrong advice

These errors stay in 4.0.0, because they are rare. The first two did not occur in 5,039 pages of public documentation:

| Rule | Text | What is wrong |
|---|---|---|
| `Modals` | `Few, if any, users have to sign in` | The message gives `must`, which changes the meaning. |
| `Nominalization` | `The API makes a comparison of two runs easy` | The replacement gives `The API compares two runs easy`. |
| `WordChoice` | The heading `acquire(node)` without code format | The replacement changes the name of the function to `get`. |
| `Modals` | `The fix should have shipped in version 2` | The message asks how strict this is, but the text is about the past. |

`vale fix --apply` writes the two incorrect replacements without a question, so review each change that it makes. If the advice is wrong, keep your text and [stop the rule](#stop-a-rule) for that part.

### Sentences and pages

- **Instructions.** `SentenceLengthProcedural` finds an instruction by its first words. In `Upgrade compares the two files`, it reads the noun `Upgrade` as a command.
- **Two instructions.** `OneInstructionPerSentence` does not find each second instruction, for example after `or`.
- **Dangers.** `SafetyInstructions` reads one paragraph at a time. A signal word in the paragraph before it does not count.
- **Terms.** `UndefinedAbbreviations` finds only abbreviations of 2 to 5 capital letters. It cannot see that a product term has no explanation.
- **Content.** The style cannot see if a statement is true, if a step is missing, or if the information is in the best order.

### Vale

- **Very long sentences.** Vale stops with exit code 2 at an instruction with approximately 13,000 characters or more.
- **Files that are not in UTF-8.** In a UTF-16 file, Vale misses errors and does not tell you. Write all files in UTF-8.

## Legal notice

<!-- vale off -->
Simplified Technical English, ASD-STE100, is a Copyright and a Trademark of ASD, Brussels, Belgium. This project is neither maintained nor endorsed by ASD. See <https://asd-ste100.org/>.
<!-- vale on -->
