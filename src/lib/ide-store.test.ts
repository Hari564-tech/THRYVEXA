import assert from "node:assert/strict";
import test from "node:test";
import { useIdeStore } from "./ide-store.ts";

test("ide-store tracks open buffers, dirty diff state, revert, and layout prefs", () => {
  useIdeStore.setState({
    tabs: [
      {
        path: "src/app.ts",
        name: "app.ts",
        language: "typescript",
        originalContent: "const a = 1;\n",
        content: "const a = 1;\n",
        sha256: "abc",
        dirty: false,
      },
    ],
    activeTabPath: "src/app.ts",
  });

  useIdeStore.getState().updateTabContent("src/app.ts", "const a = 2;\n");
  let tab = useIdeStore.getState().tabs[0];
  assert.equal(tab.dirty, true);
  assert.equal(tab.content, "const a = 2;\n");

  useIdeStore.getState().revertTab("src/app.ts");
  tab = useIdeStore.getState().tabs[0];
  assert.equal(tab.dirty, false);
  assert.equal(tab.content, "const a = 1;\n");

  useIdeStore.getState().setPanelSizes({ explorer: 22, bottom: 30 });
  assert.equal(useIdeStore.getState().panelSizes.explorer, 22);
  assert.equal(useIdeStore.getState().panelSizes.bottom, 30);

  useIdeStore.getState().closeTab("src/app.ts");
  assert.equal(useIdeStore.getState().tabs.length, 0);
  assert.equal(useIdeStore.getState().activeTabPath, null);
});
