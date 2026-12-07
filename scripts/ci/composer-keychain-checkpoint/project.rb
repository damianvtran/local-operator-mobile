# Use the already-installed xcodeproj tree (the same discovery as
# signin-app-proof/attach-tests.rb). Do not run CocoaPods or install gems.
require 'rubygems'
pod = `command -v pod`.strip
unless pod.empty?
  base = File.dirname(File.dirname(File.realpath(pod)))
  Gem.use_paths(Gem.dir, [base, File.join(base, 'libexec'), *Gem.path])
end
require 'xcodeproj'

name = 'ComposerKeychainProbe'
project = Xcodeproj::Project.new(File.join(ARGV.fetch(0), "#{name}.xcodeproj"))
app = project.new_target(:application, name, :ios, '26.5')
app.add_file_references([project.main_group.new_file(File.expand_path('Probe.swift', __dir__))])
app.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_NAME' => name,
    'PRODUCT_BUNDLE_IDENTIFIER' => 'invalid.example.composer-keychain-proof',
    'SWIFT_VERSION' => '5.0',
    'TARGETED_DEVICE_FAMILY' => '1',
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'INFOPLIST_KEY_UIApplicationSceneManifest_Generation' => 'NO',
    'CLANG_ENABLE_MODULES' => 'YES',
    'LD_RUNPATH_SEARCH_PATHS' => '$(inherited) @executable_path/Frameworks'
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.save_as(project.path, name, true)
