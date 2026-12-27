const { withMainActivity } = require("expo/config-plugins");

// Fork: Android restarts a killed app's kept task with the task's old intent and hands over the
// tapped one before the first resume. Expo drops that one, since React Native is not loaded yet, so
// a tapped alert opened Home. As the activity's own intent, Linking.getInitialURL finds it.
const METHODS = `
  // Added by withForkColdStartLink.
  private var forkResumed = false

  override fun onResume() {
    super.onResume()
    forkResumed = true
  }

  override fun onNewIntent(intent: Intent) {
    if (!forkResumed) setIntent(intent)
    super.onNewIntent(intent)
  }
`;

const CLASS = "class MainActivity : ReactActivity() {";

module.exports = function withForkColdStartLink(config) {
  return withMainActivity(config, (next) => {
    let { contents } = next.modResults;
    if (contents.includes("forkResumed")) return next;
    if (!contents.includes(CLASS) || /override fun on(Resume|NewIntent)\(/.test(contents)) {
      throw new Error("withForkColdStartLink: MainActivity changed; update this plugin.");
    }
    contents = contents.replace(CLASS, CLASS + METHODS);
    if (!/^import android\.content\.Intent$/m.test(contents)) {
      contents = contents.replace(
        "import android.os.Bundle",
        "import android.content.Intent\nimport android.os.Bundle",
      );
    }
    next.modResults.contents = contents;
    return next;
  });
};
