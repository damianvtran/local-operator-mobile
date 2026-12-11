import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.CodeSigner;
import java.security.GeneralSecurityException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.jar.JarFile;

final class AndroidPlayAabSigner {
    public static void main(String[] args) throws IOException, GeneralSecurityException {
        X509Certificate expected;
        try (var input = Files.newInputStream(Path.of(args[0]))) {
            expected = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(input);
        }
        // jarsigner can skip validity checks for a certificate explicitly trusted in its keystore.
        expected.checkValidity();

        try (var aab = new JarFile(args[1], true)) {
            // jarsigner can exit zero on a wholly unsigned archive. Require the exact leaf
            // certificate on the mandatory AAB config; strict jarsigner covers the remaining entries.
            var config = aab.getJarEntry("BundleConfig.pb");
            if (config == null || config.isDirectory()) {
                throw new GeneralSecurityException("Missing BundleConfig.pb in AAB");
            }
            try (var input = aab.getInputStream(config)) {
                // JarFile only verifies the signature and populates getCodeSigners after the full read.
                input.transferTo(OutputStream.nullOutputStream());
            }
            CodeSigner[] signers = config.getCodeSigners();
            if (signers == null || Arrays.stream(signers).noneMatch(signer ->
                    expected.equals(signer.getSignerCertPath().getCertificates().get(0)))) {
                throw new GeneralSecurityException("BundleConfig.pb is not signed by the expected upload certificate");
            }
        }
    }
}
