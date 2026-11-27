// Code shown on the "Mobile SDKs" page. Written from Veriff's SDK guides on
// devdocs.veriff.com; check those pages for the current package versions.
// Every SDK takes the same input: verification.url from POST /v1/sessions,
// created by YOUR backend (the API key never goes into the app).

window.MOBILE_SDKS = [
  {
    id: 'ios',
    label: 'iOS',
    docs: 'https://devdocs.veriff.com/docs/ios-sdk-guide',
    facts: ['Swift Package Manager (recommended)', 'iOS 15.0 or later', 'Camera, microphone and photo library permissions'],
    code: `// 1. Add the package in Xcode:
//    File > Add Package Dependencies > https://github.com/Veriff/veriff-ios-spm/
//
// 2. Info.plist: add a usage description for each, or iOS closes the app
//    when the SDK asks for the permission:
//    NSCameraUsageDescription, NSMicrophoneUsageDescription,
//    NSPhotoLibraryUsageDescription

import UIKit
import Veriff

final class VerificationService: VeriffSdkDelegate {

    // sessionUrl = verification.url, returned by YOUR backend
    // after it calls POST /v1/sessions
    func start(sessionUrl: String, from viewController: UIViewController) {
        let veriff = VeriffSdk.shared
        veriff.delegate = self
        veriff.startAuthentication(sessionUrl: sessionUrl,
                                   presentingFrom: viewController)
    }

    func sessionDidEndWithResult(_ result: Veriff.Result) {
        switch result.status {
        case .done:
            // Submitted. The decision arrives on your webhook.
            break
        case .canceled:
            // The user closed the flow.
            break
        case .error(let error):
            print("Veriff error: \\(error)")
        }
    }
}`,
  },
  {
    id: 'android',
    label: 'Android',
    docs: 'https://devdocs.veriff.com/docs/android-sdk-guide',
    facts: ['Maven repository at cdn.veriff.me', 'com.veriff:veriff-library', 'Session URLs expire after 7 days'],
    code: `// settings.gradle.kts
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://cdn.veriff.me/android/") }
    }
}

// app/build.gradle.kts (use the latest version from Veriff's docs)
dependencies {
    implementation("com.veriff:veriff-library:<latest-version>")
}

// VerificationActivity.kt
import com.veriff.Result
import com.veriff.Sdk

private const val REQUEST_VERIFF = 8000

// sessionUrl = verification.url, returned by YOUR backend
fun startVerification(sessionUrl: String) {
    val intent = Sdk.createLaunchIntent(this, sessionUrl)
    startActivityForResult(intent, REQUEST_VERIFF)
}

override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != REQUEST_VERIFF) return
    val result = Result.fromResultIntent(data) ?: return
    when (result.status) {
        Result.Status.DONE -> {
            // Submitted. The decision arrives on your webhook.
        }
        Result.Status.CANCELED -> {
            // The user closed the flow.
        }
        Result.Status.ERROR -> {
            // Veriff already showed the error to the user: just log it.
            Log.w("Veriff", "Verification error: \${result.error}")
        }
    }
}`,
  },
  {
    id: 'react-native',
    label: 'React Native',
    docs: 'https://devdocs.veriff.com/docs/react-native-sdk-guide',
    facts: ['npm package @veriff/react-native-sdk', 'One call: launchVeriff({ sessionUrl })', 'Wraps the native iOS and Android SDKs'],
    code: `// npm install @veriff/react-native-sdk --save

import VeriffSdk from '@veriff/react-native-sdk';

export async function verifyIdentity() {
  // Ask YOUR backend to create the session (it calls POST /v1/sessions)
  const res = await fetch('https://api.acme.example/verification-sessions', { method: 'POST' });
  const { sessionUrl } = await res.json();

  const result = await VeriffSdk.launchVeriff({ sessionUrl });

  switch (result.status) {
    case VeriffSdk.statusDone:
      // Submitted. The decision arrives on your webhook.
      break;
    case VeriffSdk.statusCanceled:
      // The user closed the flow.
      break;
    case VeriffSdk.statusError:
      console.warn('Veriff error code:', result.error);
      break;
  }
}`,
  },
  {
    id: 'flutter',
    label: 'Flutter',
    docs: 'https://devdocs.veriff.com/docs/flutter-plugin',
    facts: ['pub.dev package veriff_flutter', 'Configuration(sessionUrl) + Veriff().start()', 'Wraps the native iOS and Android SDKs'],
    code: `// pubspec.yaml: add veriff_flutter (latest version on pub.dev)
//   flutter pub add veriff_flutter

import 'package:flutter/services.dart';
import 'package:veriff_flutter/veriff_flutter.dart';

// sessionUrl = verification.url, returned by YOUR backend
Future<void> verifyIdentity(String sessionUrl) async {
  final config = Configuration(sessionUrl);
  final veriff = Veriff();

  try {
    final Result result = await veriff.start(config);
    switch (result.status) {
      case Status.done:
        // Submitted. The decision arrives on your webhook.
        break;
      case Status.canceled:
        // The user closed the flow.
        break;
      case Status.error:
        print('Veriff error: \${result.error}');
        break;
      default:
        break;
    }
  } on PlatformException catch (e) {
    print('Could not start Veriff: \$e');
  }
}`,
  },
];
