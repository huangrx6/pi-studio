// Must be imported before any @noble/* or Noise cryptography so crypto.getRandomValues is installed.
import 'react-native-get-random-values';
import { registerRootComponent } from 'expo';
import { App } from './src/App';

registerRootComponent(App);
