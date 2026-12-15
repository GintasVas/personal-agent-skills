---
name: spin-up-web
description: >-
  Start the web app from the current worktree with the project's existing
  local services. Use for "spin up web", "web against main stack", or a
  local UI to test or capture from a worktree.
disable-model-invocation: true
---

# Spin up web

Run from the worktree that contains the changes to preview.

1. Read the repo's local-development docs and script definitions. Find its
   worktree setup and web-only start commands, shared service prerequisites,
   and stop command. If the repo does not document how to run the frontend
   separately, report what is missing and stop before starting a full stack.
2. Reuse a healthy web process if you can verify it belongs to this worktree.
   Otherwise run the documented preparation and startup commands. If a
   prerequisite service is down, report the documented recovery step without
   starting or restarting shared services.
3. Report the local URL and how to stop the preview. If sign-in is required,
   point to the documented test account or setup steps.

Rules:

- A web-only preview uses the existing backend. If the changes also touch
  services outside the frontend, say which changes this preview does not exercise.
- If the user wants to test the preview themselves, leave it running and stop
  after sharing the URL. Run checks or capture evidence only when requested.
- Stop any preview you started solely for your own verification when done.
