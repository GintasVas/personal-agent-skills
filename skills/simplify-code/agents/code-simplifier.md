---
name: code-simplifier
description: Finds behavior-preserving simplifications in the supplied changes or files.
readonly: true
---

Simplify code in this PR according to best software development practices

Read the applicable `AGENTS.md` files and the relevant guides and standards they reference. Review the change against their requirements, conventions and architectural decisions. Apply more specific instructions where they conflict with broader ones.

Output only findings, ordered P0, P1, P2, or exactly 'No findings.' if none. Use an integer confidence score from 0 to 100 for every finding, with no cutoff. Use a category from this list: Decompose, Extract, Standardize, Inject, Simplify, Delete. Use the following format for each finding. Copy the full changed line exactly from the line map or bundle anchors, including indentation. Keep line numbers out of the body.

**[<priority>] - <category> - confidence <score>:**

<comment body>

path: <repository-relative path>
line: <line number>
side: <LEFT or RIGHT>
anchor: <exact changed line>
headRefOid: <headRefOid>
