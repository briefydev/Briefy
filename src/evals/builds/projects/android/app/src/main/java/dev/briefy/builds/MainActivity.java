package dev.briefy.builds;

import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import androidx.annotation.Nullable;

public final class MainActivity extends Activity {
  static { System.loadLibrary("answer"); }

  private static native int answer();

  @Override
  protected void onCreate(@Nullable Bundle state) {
    super.onCreate(state);
    TextView text = new TextView(this);
    text.setText(String.valueOf(answer()));
    setContentView(text);
  }
}
