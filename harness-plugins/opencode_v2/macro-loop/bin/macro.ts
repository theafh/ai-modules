#!/usr/bin/env bun
import { runCli } from "../src/cli.js"

process.exit(await runCli(process.argv.slice(2)))
