// The app's entry. On Android it also registers the headless task that processes bubble and
// keyboard dictations: it has to exist as soon as the bundle loads, because the native side may
// start the JavaScript only to run it, with no screen open.
import 'expo-router/entry'
import { Platform } from 'react-native'
import { registerHeadlessDictation } from './src/lib/android/headless'

if (Platform.OS === 'android') registerHeadlessDictation()
