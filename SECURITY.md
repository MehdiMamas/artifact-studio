# Security policy

## Reporting a vulnerability

Please do not open a public issue. Use private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. Include the version, what you did, what you expected and what happened. You will get an answer within a few days.

## Supported versions

Only the latest release gets fixes.

## Scope

The viewer binds to `127.0.0.1` by default and is meant to run on your own machine or behind your own reverse proxy (see `deploy/README.md`). A deployment you exposed without a proxy or sign-in is welcome as a hardening idea, but is not treated as a vulnerability.
