/**
 * Service worker of the private build (`npm run build:private`): the public worker plus
 * features that are not in the Store package. Nothing under `src/private` is bundled otherwise.
 */
import '../background/editor-mode';
import './task-watch/background';
