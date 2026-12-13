package com.mudprinter.host;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Result of an app update handed to Android by Updater.install(). */
public class InstallReceiver extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context ctx, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        switch (status) {
            case PackageInstaller.STATUS_PENDING_USER_ACTION:
                // Android's own "Install" screen; the person must tap Install
                Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(confirm);
                    Updater.installMessage = "Tap Install on Android's screen to finish the update.";
                }
                break;
            case PackageInstaller.STATUS_SUCCESS:
                Updater.installMessage = "Update installed.";
                break;
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                Updater.installMessage = "Update cancelled.";
                break;
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                Updater.installMessage = "Update failed: the new build is signed with a different key, so it "
                        + "can't install over this app. Nothing was changed.";
                break;
            default:
                String m = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                Updater.installMessage = "Update failed" + (m != null ? ": " + m : ".") + " Nothing was changed.";
        }
    }
}
