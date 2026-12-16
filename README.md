# Browser video checks

This repository tests video workflows in a real browser on GitHub-hosted machines. It contains the test harness, the runner matrix and the public metrics schema. The application and media are supplied privately for each authorized run.

## What runs

Playwright drives a windowed browser, with a virtual display on Linux. The browser performs all decoding, analysis and rendering. Node serves static files on loopback, drives the UI and records results. Tests use the upload chooser, playback controls, rendered overlays, captions, ranking, pointer swipes, export and replay. Each case starts in a fresh browser context. Cases run independently so a failed case cannot mark the rest as passed.

The matrix covers Windows x64 and ARM64, Linux x64 and ARM64, Intel macOS and Apple silicon macOS. The WebKit check is an engine compatibility check. It does not measure Safari on a physical Mac. Runner timings depend on CPU scheduling and codec support. Hardware hints describe browser capability only.

## Results

Open **Actions → Browser video checks**. Each job summary lists its own checks. The downloadable JSON is limited to fixed labels, pass or failure stages and numeric observations. Times include UI work. The active speaker reference uses selected stable moments from a previous run. Agreement is a regression check, not a claim of human-verified accuracy. The test requires at least 85% sample agreement. Unsupported codecs and missing APIs fail visibly.

## Running safely

The repository owner manually dispatches the workflow on the main branch. Use a fresh short-lived download URL and an independent AES-256-GCM key in Actions secrets. The sealed payload is a 12-byte IV, encrypted gzip tar and 16-byte tag. Only the preparation step receives these secrets. The package must come from a trusted producer. The browser receives no GitHub credentials. Do not enable debug tracing, use untrusted pull requests, or publish the browser profile, screenshots, raw console, temporary inputs or test downloads. Runner files are removed after testing and summary artifacts expire after seven days.

A deployment of the app to a public URL would let visitors inspect its browser assets. This suite only serves its private build on the runner's loopback interface.
