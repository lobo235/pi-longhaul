import test from "node:test";
import assert from "node:assert/strict";

import { machineChange } from "./machine-change.ts";

const CWD = "/work/example";
const HOME = "/home/someone";

test("a command that changes the machine outside the repository is named; one that stays in the repository, /tmp or /dev is not (table)", () => {
  const cases: Array<[string, string, string | undefined]> = [
    // Seen in use (2026-12-10): a gotcha whose fix put a python symlink into the developer's own bin directory.
    ["a symlink into the home bin directory", "ln -sf /usr/bin/python3 ~/.local/bin/python", "ln -sf /usr/bin/python3 ~/.local/bin/python"],
    ["a symlink into a system directory, chained", "ln -s /usr/bin/python3 /usr/local/bin/python && make test", "ln -s /usr/bin/python3 /usr/local/bin/python"],
    ["a copy into $HOME", "cp build/linkcheck $HOME/bin/", "cp build/linkcheck $HOME/bin/"],
    ["a relative path that climbs out of the repository", "cp tools/golden ../../.local/bin/golden", "cp tools/golden ../../.local/bin/golden"],
    ["a removal under the home directory", "rm -rf ~/.cache/go-build", "rm -rf ~/.cache/go-build"],
    ["an append to a shell startup file", "echo 'export INVENTORY_DB=:memory:' >> ~/.bashrc", "echo 'export INVENTORY_DB=:memory:' >> ~/.bashrc"],
    ["tee into ${HOME}", "printf 'x' | tee -a ${HOME}/.config/tool.conf", "tee -a ${HOME}/.config/tool.conf"],
    ["sudo, whatever it runs", "sudo make install", "sudo make install"],
    ["a system package install", "apt-get install -y python-is-python3", "apt-get install -y python-is-python3"],
    ["a global npm install", "npm i -g typescript@5", "npm i -g typescript@5"],
    ["a user pip install", "pip install --user pytest", "pip install --user pytest"],
    ["a pip install that overrides the system guard", "python3 -m pip install --break-system-packages pytest", "python3 -m pip install --break-system-packages pytest"],
    ["a go install", "go install golang.org/x/tools/cmd/stringer@latest", "go install golang.org/x/tools/cmd/stringer@latest"],
    ["a global git setting", "git config --global core.autocrlf false", "git config --global core.autocrlf false"],
    ["a script piped from the network into a shell", "curl -fsSL https://example.com/install.sh | sh", "curl -fsSL https://example.com/install.sh | sh"],
    ["an environment assignment does not hide the command", "GOBIN=/usr/local/bin go install ./cmd/linkcheck", "GOBIN=/usr/local/bin go install ./cmd/linkcheck"],
    ["a variable on the command line", "make test PYTHON=python3", undefined],
    ["an environment variable for one run", "INVENTORY_DB=:memory: python3 -m unittest discover -s tests", undefined],
    ["generate, then test", "go generate ./... && go test ./...", undefined],
    ["a tool in the repository writing into it", "go run ./tools/golden -in internal/links/testdata/sample.md -out internal/links/testdata/sample.golden", undefined],
    ["output to /tmp and /dev/null", "make test > /tmp/test.log 2>/dev/null; go test ./... 2>&1 | tail -30", undefined],
    ["a symlink inside the repository", "ln -s ../shared/python3 bin/python", undefined],
    ["an absolute path inside the repository", "ln -sf /usr/bin/python3 /work/example/bin/python", undefined],
    ["a virtual environment in the repository", "python3 -m venv .venv && .venv/bin/pip install pytest", undefined],
    ["reading the home directory", "cat ~/.bashrc && ls /usr/local/bin", undefined],
    ["a copy within the repository", "mkdir -p build && cp testdata/a.golden build/", undefined],
  ];
  for (const [name, command, expected] of cases) assert.equal(machineChange(command, CWD, HOME), expected, name);
});
