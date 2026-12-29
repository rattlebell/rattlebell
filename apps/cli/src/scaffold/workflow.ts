// The last workflow of docs/ci.md, which the bundle of bell cannot read.
export const WORKFLOW_TEXT = `name: Package

on:
  push:
    branches: [main]
    tags: ['v*']
  pull_request:

jobs:
  package:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-node@v7
        with:
          node-version: 24

      - name: Install bell
        run: npm install --global rattlebell

      - uses: actions/cache@v4
        with:
          path: ~/.rattlebell/store
          key: rattlebell-store-\${{ runner.os }}-\${{ hashFiles('rattlebell.lock') }}
          restore-keys: rattlebell-store-\${{ runner.os }}-

      - name: Install dependencies
        run: bell install

      - name: Build
        run: bell build

      - name: Test
        run: bell test

      - name: Prove
        run: bell check

      - name: Check the package
        if: \${{ !startsWith(github.ref, 'refs/tags/v') }}
        run: bell publish --dry-run

      - name: Publish
        if: \${{ startsWith(github.ref, 'refs/tags/v') }}
        run: bell publish
        env:
          RATTLEBELL_TOKEN: \${{ secrets.RATTLEBELL_TOKEN }}
`;
