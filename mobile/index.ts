import { registerRootComponent } from "expo";

import App from "./App";
import { engine } from "./src/app";

// The trip engine listens to the Android service before any screen exists, and picks up a trip
// that was running when the app was closed.
engine.attach();
engine.resume();

registerRootComponent(App);
