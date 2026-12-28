Pod::Spec.new do |s|
  s.name = 'LopSendBackground'
  s.version = '1.0.0'
  s.summary = 'Brief execution time for an in-flight send'
  s.description = 'Balances UIKit background assertions for work already submitted by the user.'
  s.license = { :type => 'LicenseRef-MITNC-1.1', :file => '../../../LICENSE' }
  s.author = 'Local Operator contributors'
  s.homepage = 'https://github.com/damianvtran/local-operator-mobile'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { git: 'https://github.com/damianvtran/local-operator-mobile.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
