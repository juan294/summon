# Historical launchd example

For Errors 37 and 38, use this fragment only to compare an existing job with the historical workaround. The report omitted the original client version and did not establish the cause. The sample values are neither default settings nor measured minimums.

```xml
<key>ProgramArguments</key>
<array>
  <string>/bin/bash</string>
  <string>-c</string>
  <string>exec /bin/bash /project/scripts/agent.sh</string>
</array>
<key>HardResourceLimits</key>
<dict><key>NumberOfFiles</key><integer>122880</integer></dict>
<key>SoftResourceLimits</key>
<dict><key>NumberOfFiles</key><integer>122880</integer></dict>
<key>EnvironmentVariables</key>
<dict>
  <key>HOME</key><string>/Users/you</string>
  <key>TERM</key><string>xterm-256color</string>
  <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin</string>
</dict>
```

Use the job's actual paths and minimum environment. Quote the script path inside the shell string if it contains spaces. The wrapper's `exec` replaces its shell. Set descriptor limits from observations. A process cannot raise its soft limit beyond the hard limit.

This fragment grants no installation or launch authority. For an authorized comparison, hold arguments, working directory, identity, limits and environment constant. Compare direct execution with the wrapper under the same scheduler. Check expected output, sanitized logs and exit status in both cases.
