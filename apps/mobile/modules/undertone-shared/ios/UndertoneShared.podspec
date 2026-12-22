Pod::Spec.new do |s|
  s.name           = 'UndertoneShared'
  s.version        = '0.1.0'
  s.summary        = 'What the Undertone app shares with its keyboard'
  s.description    = 'App Group container files, Darwin notifications and the shared Keychain group, plus UndertoneKit (the keyboard and session contract).'
  s.author         = 'Undertone'
  s.homepage       = 'https://example.invalid/undertone'
  s.license        = { :type => 'Proprietary' }
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  # Kit/ is a copy of native/UndertoneKit/Sources/UndertoneKit (scripts/sync-native-kit.mjs).
  s.source_files = 'UndertoneSharedModule.swift', 'Kit/**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
